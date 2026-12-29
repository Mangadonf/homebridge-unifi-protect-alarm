"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LegacyAlarmBackend = exports.PublicAlarmBackend = exports.ProtectClient = void 0;
exports.decodeUpdatePacket = decodeUpdatePacket;
const node_https_1 = __importDefault(require("node:https"));
const node_tls_1 = __importDefault(require("node:tls"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_events_1 = require("node:events");
const node_zlib_1 = __importDefault(require("node:zlib"));
const http_1 = require("./http");
const ws_1 = require("./ws");
const types_1 = require("./types");
const INTEGRATION = '/proxy/protect/integration';
/** Largest decompressed frame accepted from the private-API websocket (legacy backend). */
const MAX_INFLATED_BYTES = 16 * 1024 * 1024;
/* ------------------------------------------------------------------------ */
/* Public Integration API: devices + events                                  */
/* ------------------------------------------------------------------------ */
/**
 * Talks to the official Protect Integration API with an API key.
 * Emits:
 *  - "device" (envelope: WsEnvelope)     from /v1/subscribe/devices
 *  - "event"  (envelope: WsEnvelope)     from /v1/subscribe/events
 *  - "devicesSocket" (connected: boolean)
 *  - "eventsSocket" (connected: true)
 */
class ProtectClient extends node_events_1.EventEmitter {
    opts;
    agent;
    base;
    devicesWs;
    eventsWs;
    /** Device families (modelKey) the last listDevices() got a 404 for: nothing is known about their devices. */
    unavailableFamilies = new Set();
    constructor(opts) {
        super();
        this.opts = opts;
        const pin = opts.verifySsl ? undefined : normaliseFingerprint(opts.tlsFingerprint);
        // With a pin, connections are refused from the start: until secureTransport() has trusted the
        // pinned certificate, a request fails instead of sending the API key to an unchecked console.
        this.agent = new node_https_1.default.Agent({
            rejectUnauthorized: !!(opts.verifySsl || pin),
            keepAlive: true,
            ...(pin && {
                checkServerIdentity: (_host, cert) => normaliseFingerprint(cert.fingerprint256) === pin
                    ? undefined
                    : new Error(`TLS certificate fingerprint mismatch (got ${cert.fingerprint256})`),
            }),
        });
        this.base = `https://${opts.host}`;
    }
    get host() {
        return this.opts.host;
    }
    /**
     * Reads the console certificate without sending any application data (no API key),
     * and returns its SHA-256 fingerprint ("AA:BB:...") and PEM.
     */
    probeCertificate(timeoutMs = 10_000) {
        const { hostname, port } = splitHost(this.opts.host);
        return new Promise((resolve, reject) => {
            const sock = node_tls_1.default.connect({ host: hostname, port, servername: node_net_isIP(hostname) ? undefined : hostname, rejectUnauthorized: false });
            const timer = setTimeout(() => sock.destroy(new Error(`TLS probe timeout after ${timeoutMs} ms`)), timeoutMs);
            sock.once('secureConnect', () => {
                clearTimeout(timer);
                const cert = sock.getPeerCertificate();
                sock.end();
                if (!cert || !cert.raw) {
                    reject(new Error('the console did not present a certificate'));
                    return;
                }
                const b64 = cert.raw.toString('base64').match(/.{1,64}/g).join('\n');
                resolve({ fingerprint: cert.fingerprint256, pem: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n` });
            });
            sock.once('error', (err) => {
                clearTimeout(timer);
                reject(err);
            });
        });
    }
    /**
     * Must run before the first request. Three modes:
     *  - verifySsl: standard CA + hostname verification.
     *  - tlsFingerprint: the console certificate is pinned. Every connection (HTTP and websockets) is
     *    verified against it; on mismatch nothing is sent and this throws (it can be called again).
     *  - neither: encrypted but unauthenticated; a warning gives the fingerprint to pin.
     */
    async secureTransport() {
        const pin = normaliseFingerprint(this.opts.tlsFingerprint);
        if (this.opts.verifySsl) {
            return;
        }
        let probe;
        try {
            probe = await this.probeCertificate();
        }
        catch (err) {
            if (pin) {
                throw new Error(`cannot read the console certificate to check the pinned fingerprint: ${err.message}.`);
            }
            this.opts.log.warn(`TLS certificate of ${this.opts.host} is NOT verified, and it could not be read (${err.message}). ` +
                'Set "tlsFingerprint" to protect the API key against interception.');
            return;
        }
        if (!pin) {
            this.opts.log.warn(`TLS certificate of ${this.opts.host} is NOT verified. To protect the API key against interception, set "tlsFingerprint" to ${probe.fingerprint}`);
            return;
        }
        if (normaliseFingerprint(probe.fingerprint) !== pin) {
            throw new Error(`TLS certificate fingerprint mismatch for ${this.opts.host}: expected ${this.opts.tlsFingerprint}, got ${probe.fingerprint}. ` +
                'Nothing was sent. If the console certificate was renewed, update "tlsFingerprint"; otherwise someone may be intercepting the traffic.');
        }
        // Trust exactly this certificate; the agent re-checks the fingerprint on every connection.
        this.agent.options.ca = [probe.pem];
        this.agent.destroy();
        this.opts.log.info(`TLS certificate of ${this.opts.host} pinned (${probe.fingerprint.slice(0, 11)}…)`);
    }
    /** Serialises calls with at least 150 ms between them (max ~6-7 requests/s). */
    throttle() {
        const MIN_GAP_MS = 150;
        const prev = this.queue ?? Promise.resolve();
        const next = prev.then(async () => {
            // Loop: a timer can fire a millisecond early against Date.now().
            let wait;
            while ((wait = (this.lastCallAt ?? 0) + MIN_GAP_MS - Date.now()) > 0) {
                await new Promise((r) => setTimeout(r, wait));
            }
            this.lastCallAt = Date.now();
        });
        this.queue = next.catch(() => undefined);
        return next;
    }
    authHeaders() {
        return { 'X-API-KEY': this.opts.apiKey };
    }
    async call(method, path, body) {
        // v0.3: the integration API allows 10 requests/s per key. Space calls out and retry on 429.
        let res;
        for (let attempt = 0; ; attempt++) {
            await this.throttle();
            res = await (0, http_1.request)({
                method,
                url: `${this.base}${INTEGRATION}${path}`,
                headers: { 'X-API-KEY': this.opts.apiKey },
                body,
                agent: this.agent,
            });
            if (res.status !== 429 || attempt >= 4) {
                break;
            }
            const wait = 1000 * (attempt + 1);
            this.opts.log.debug(`${method} ${path}: rate limited, retrying in ${wait} ms`);
            await new Promise((r) => setTimeout(r, wait));
        }
        if (res.status === 401 || res.status === 403) {
            throw new http_1.HttpError(`${method} ${path}: API key rejected (HTTP ${res.status})`, res.status, res.body);
        }
        if (res.status < 200 || res.status >= 300) {
            throw new http_1.HttpError(`${method} ${path}: HTTP ${res.status} ${JSON.stringify(res.body ?? '')}`, res.status, res.body);
        }
        return res.body;
    }
    async metaInfo() {
        return this.call('GET', '/v1/meta/info');
    }
    /** The console itself (`GET /v1/nvrs`: id, name, type, mac). Some firmware returns a list. */
    async nvrInfo() {
        const body = await this.call('GET', '/v1/nvrs');
        return (Array.isArray(body) ? body[0] : body) ?? {};
    }
    /**
     * Fetch every device family the plugin can expose. Missing endpoints (older firmware) are skipped
     * and noted in `unavailableFamilies`. Throws unless every other family gives a proper list.
     */
    async listDevices() {
        const families = [
            ['/v1/sensors', 'sensor'],
            ['/v1/sirens', 'siren'],
            ['/v1/relays', 'relay'],
            ['/v1/fobs', 'fob'],
            ['/v1/alarm-hubs', 'linkstation'],
        ];
        const out = [];
        const unavailable = new Set();
        for (const [path, modelKey] of families) {
            try {
                const items = await this.call('GET', path);
                if (!Array.isArray(items)) {
                    throw new Error(`GET ${path}: unexpected answer (not a list)`);
                }
                for (const item of items) {
                    out.push({ ...item, modelKey: item.modelKey ?? modelKey });
                }
            }
            catch (err) {
                if (err instanceof http_1.HttpError && err.status === 404) {
                    this.opts.log.debug(`${path} not available on this console, skipping`);
                    unavailable.add(modelKey);
                    continue;
                }
                throw err;
            }
        }
        this.unavailableFamilies = unavailable;
        return out;
    }
    playSiren(id, durationSeconds) {
        return this.call('POST', `/v1/sirens/${encodeURIComponent(id)}/play`, { duration: durationSeconds });
    }
    stopSiren(id) {
        return this.call('POST', `/v1/sirens/${encodeURIComponent(id)}/stop`);
    }
    /** 5-second test sound (`POST /v1/sirens/{id}/test-sound`). */
    testSiren(id) {
        return this.call('POST', `/v1/sirens/${encodeURIComponent(id)}/test-sound`, {});
    }
    /** Fires an Alarm Manager "Webhook" trigger (`POST /v1/alarm-manager/webhook/{id}`). */
    async alarmWebhook(triggerId) {
        const id = encodeURIComponent(triggerId);
        try {
            return await this.call('POST', `/v1/alarm-manager/webhook/${id}`);
        }
        catch (err) {
            // Keep the trigger ID out of the logs.
            err.message = err.message.split(id).join('<webhook id>');
            throw err;
        }
    }
    setRelayOutput(id, outputId, on) {
        return this.call('POST', `/v1/relays/${encodeURIComponent(id)}/outputs/${encodeURIComponent(outputId)}/activate`, { state: on ? 'on' : 'off' });
    }
    wsUrl(path) {
        return `wss://${this.opts.host}${INTEGRATION}${path}`;
    }
    startSockets() {
        const headers = async () => this.authHeaders();
        this.devicesWs = new ws_1.ReconnectingSocket({
            name: 'devices',
            url: () => this.wsUrl('/v1/subscribe/devices'),
            headers,
            agent: this.agent,
            log: this.opts.log,
            heartbeatMs: 120_000,
        });
        this.devicesWs.on('message', (data) => this.dispatch('device', data));
        this.devicesWs.on('connected', () => this.emit('devicesSocket', true));
        this.devicesWs.on('disconnected', () => this.emit('devicesSocket', false));
        this.devicesWs.start();
        this.eventsWs = new ws_1.ReconnectingSocket({
            name: 'events',
            url: () => this.wsUrl('/v1/subscribe/events'),
            headers,
            agent: this.agent,
            log: this.opts.log,
            heartbeatMs: 120_000,
        });
        this.eventsWs.on('connected', () => this.emit('eventsSocket', true));
        this.eventsWs.on('message', (data) => this.dispatch('event', data));
        this.eventsWs.start();
    }
    stopSockets() {
        this.devicesWs?.stop();
        this.eventsWs?.stop();
    }
    dispatch(kind, data) {
        let msg;
        try {
            msg = JSON.parse(String(data));
        }
        catch {
            return;
        }
        if (!msg || typeof msg !== 'object' || !msg.item || !msg.item.modelKey) {
            return;
        }
        // Bulk frames carry a list of ids sharing one payload.
        const ids = Array.isArray(msg.item.id) ? msg.item.id : [msg.item.id];
        for (const id of ids) {
            this.emit(kind, { type: msg.type, item: { ...msg.item, id } });
        }
    }
}
exports.ProtectClient = ProtectClient;
/** Arm profiles from an API answer. Anything but a list is a failed read, not "no profile". */
function profileList(raw) {
    if (!Array.isArray(raw)) {
        throw new Error('unexpected answer for the arm profiles (not a list)');
    }
    return raw.map((p) => (0, types_1.normaliseArmProfile)(p)).filter((p) => !!p);
}
/** Protect 7.4+: /v1/external/arm-profiles + /v1/subscribe/updates?modelKeys=externalArmProfile. */
class PublicAlarmBackend extends node_events_1.EventEmitter {
    client;
    log;
    name = 'public';
    ws;
    constructor(client, log) {
        super();
        this.client = client;
        this.log = log;
    }
    get socketConnected() {
        return this.ws?.connected ?? false;
    }
    async listProfiles() {
        return profileList(await this.client.call('GET', '/v1/external/arm-profiles'));
    }
    async arm(profileId) {
        const raw = await this.client.call('POST', `/v1/external/arm-profiles/${encodeURIComponent(profileId)}/actions/arm`);
        return raw ? (0, types_1.normaliseArmProfile)(raw) : undefined;
    }
    async disarm(profileId) {
        const raw = await this.client.call('POST', `/v1/external/arm-profiles/${encodeURIComponent(profileId)}/actions/disarm`);
        return raw ? (0, types_1.normaliseArmProfile)(raw) : undefined;
    }
    start() {
        this.ws = new ws_1.ReconnectingSocket({
            name: 'alarm',
            url: () => this.client.wsUrl('/v1/subscribe/updates?modelKeys=externalArmProfile'),
            headers: async () => this.client.authHeaders(),
            agent: this.client.agent,
            log: this.log,
            heartbeatMs: 120_000,
        });
        this.ws.on('connected', () => this.emit('socket', true));
        this.ws.on('disconnected', () => this.emit('socket', false));
        this.ws.on('message', (data) => {
            let msg;
            try {
                msg = JSON.parse(String(data));
            }
            catch {
                return;
            }
            const item = msg?.item;
            if (!item || item.modelKey !== 'externalArmProfile' || typeof item.id !== 'string') {
                return;
            }
            if (msg.type === 'remove') {
                this.emit('removed', item.id);
                return;
            }
            // Updates may be partial: the controller merges them into its cache.
            this.emit('partial', item);
        });
        this.ws.start();
    }
    stop() {
        this.ws?.stop();
    }
}
exports.PublicAlarmBackend = PublicAlarmBackend;
/**
 * Protect < 7.4: undocumented UniFi OS Alarm Manager API, session login
 * with a local Super Admin account (no MFA). Same profile model as the public API.
 */
class LegacyAlarmBackend extends node_events_1.EventEmitter {
    client;
    username;
    password;
    log;
    name = 'legacy';
    ws;
    cookie;
    csrf;
    loginPromise;
    constructor(client, username, password, log) {
        super();
        this.client = client;
        this.username = username;
        this.password = password;
        this.log = log;
    }
    get socketConnected() {
        return this.ws?.connected ?? false;
    }
    async login() {
        if (this.loginPromise) {
            return this.loginPromise;
        }
        this.loginPromise = (async () => {
            const res = await (0, http_1.request)({
                method: 'POST',
                url: `https://${this.client.host}/api/auth/login`,
                body: { username: this.username, password: this.password, rememberMe: true },
                agent: this.client.agent,
            });
            if (res.status === 499) {
                throw new http_1.HttpError('login: this account has 2FA enabled; use a local-only account without MFA', res.status);
            }
            if (res.status === 429) {
                throw new http_1.HttpError('login: console is rate-limiting logins', res.status);
            }
            if (res.status !== 200) {
                throw new http_1.HttpError(`login rejected (HTTP ${res.status})`, res.status);
            }
            const setCookie = res.headers['set-cookie'] ?? [];
            const token = setCookie.map((c) => c.split(';')[0]).find((c) => c.startsWith('TOKEN='));
            if (!token) {
                throw new http_1.HttpError('login: no TOKEN cookie in response', res.status);
            }
            this.cookie = token;
            const header = (res.headers['x-updated-csrf-token'] ?? res.headers['x-csrf-token']);
            this.csrf = header ?? csrfFromJwt(token.slice('TOKEN='.length));
        })().finally(() => {
            this.loginPromise = undefined;
        });
        return this.loginPromise;
    }
    headers() {
        const h = {};
        if (this.cookie) {
            h.Cookie = this.cookie;
        }
        if (this.csrf) {
            h['X-CSRF-Token'] = this.csrf;
        }
        return h;
    }
    async call(method, path, retry = true) {
        if (!this.cookie) {
            await this.login();
        }
        const res = await (0, http_1.request)({ method, url: `https://${this.client.host}${path}`, headers: this.headers(), agent: this.client.agent });
        const updated = res.headers['x-updated-csrf-token'];
        if (updated) {
            this.csrf = updated;
        }
        if ((res.status === 401 || res.status === 403) && retry) {
            this.cookie = undefined;
            await this.login();
            return this.call(method, path, false);
        }
        if (res.status === 403) {
            throw new http_1.HttpError(`${method} ${path}: forbidden; Alarm Manager requires a Super Admin account`, 403);
        }
        if (res.status < 200 || res.status >= 300) {
            throw new http_1.HttpError(`${method} ${path}: HTTP ${res.status}`, res.status, res.body);
        }
        return res.body;
    }
    async listProfiles() {
        return profileList(await this.call('GET', '/api/v2/alarms/profiles'));
    }
    async arm(profileId) {
        const raw = await this.call('POST', `/api/v2/alarms/profiles/${encodeURIComponent(profileId)}/actions/arm`);
        return raw ? (0, types_1.normaliseArmProfile)(raw) : undefined;
    }
    async disarm(profileId) {
        const raw = await this.call('POST', `/api/v2/alarms/profiles/${encodeURIComponent(profileId)}/actions/disarm`);
        return raw ? (0, types_1.normaliseArmProfile)(raw) : undefined;
    }
    start() {
        this.ws = new ws_1.ReconnectingSocket({
            name: 'alarm-legacy',
            url: () => `wss://${this.client.host}/proxy/protect/ws/updates`,
            headers: async () => {
                if (!this.cookie) {
                    await this.login();
                }
                return this.headers();
            },
            onAuthRejected: async () => {
                this.cookie = undefined;
            },
            agent: this.client.agent,
            log: this.log,
            heartbeatMs: 30_000,
        });
        this.ws.on('connected', () => this.emit('socket', true));
        this.ws.on('disconnected', () => this.emit('socket', false));
        this.ws.on('message', (data, isBinary) => {
            if (!isBinary) {
                return;
            }
            let frames;
            try {
                frames = decodeUpdatePacket(Buffer.isBuffer(data) ? data : Buffer.from(data));
            }
            catch {
                return;
            }
            const action = frames[0];
            if (frames.length < 2 || !action || action.modelKey !== 'externalArmProfile') {
                return;
            }
            const item = { ...frames[1], id: action.id ?? frames[1].id };
            if (action.action === 'remove' && typeof item.id === 'string') {
                this.emit('removed', item.id);
            }
            else {
                this.emit('partial', item);
            }
        });
        this.ws.start();
    }
    stop() {
        this.ws?.stop();
    }
}
exports.LegacyAlarmBackend = LegacyAlarmBackend;
/** Protect private-API update packet: frames of [type u8, format u8, deflated u8, reserved u8, size u32 BE, payload]. */
function decodeUpdatePacket(data) {
    const frames = [];
    let offset = 0;
    while (offset < data.length) {
        if (offset + 8 > data.length) {
            throw new Error('truncated header');
        }
        const format = data.readUInt8(offset + 1);
        const deflated = data.readUInt8(offset + 2);
        const size = data.readUInt32BE(offset + 4);
        offset += 8;
        let payload = data.subarray(offset, offset + size);
        if (payload.length !== size) {
            throw new Error('truncated payload');
        }
        offset += size;
        if (deflated) {
            // Cap the output: a small compressed frame must not exhaust Homebridge's memory.
            payload = node_zlib_1.default.inflateSync(payload, { maxOutputLength: MAX_INFLATED_BYTES });
        }
        if (format === 1) {
            frames.push(JSON.parse(payload.toString('utf8')));
        }
        else if (format === 2) {
            frames.push(payload.toString('utf8'));
        }
        else {
            frames.push(payload);
        }
    }
    return frames;
}
function csrfFromJwt(jwt) {
    const parts = jwt.split('.');
    if (parts.length !== 3) {
        return undefined;
    }
    try {
        const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        return typeof claims.csrfToken === 'string' ? claims.csrfToken : undefined;
    }
    catch {
        return undefined;
    }
}

function node_net_isIP(h) {
    return require("node:net").isIP(h) !== 0;
}
/** "host", "host:port", "[v6]" or "[v6]:port". */
function splitHost(host) {
    const m = /^\[([0-9a-fA-F:.]+)\](?::(\d+))?$/.exec(host) ?? /^([^:\[\]]+)(?::(\d+))?$/.exec(host);
    return { hostname: m ? m[1] : host, port: m && m[2] ? Number(m[2]) : 443 };
}
function normaliseFingerprint(fp) {
    return fp ? String(fp).replace(/[^0-9a-fA-F]/g, '').toUpperCase() : undefined;
}
exports.splitHost = splitHost;
exports.normaliseFingerprint = normaliseFingerprint;
