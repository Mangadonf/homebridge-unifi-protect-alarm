"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.UniFiProtectAlarmPlatform = void 0;
const settings_1 = require("./settings");
const client_1 = require("./protect/client");
const alarm_controller_1 = require("./alarm-controller");
const security_system_1 = require("./accessories/security-system");
const devices_1 = require("./accessories/devices");
const extras_1 = require("./accessories/extras");
/** Open events kept to resolve partial "update" frames; older ones are dropped first. */
const MAX_OPEN_EVENTS = 500;
/** Delay between two attempts to check the pinned certificate at startup. */
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 60_000;
/** An accessory is removed once its device has been missing from every complete device list for this long. */
const MISSING_MS = 60 * 60_000;
class UniFiProtectAlarmPlatform {
    log;
    api;
    cfg;
    client;
    backend;
    controller;
    security;
    /** Protect version and NVR MAC, for the security system's Accessory Information. */
    consoleInfo;
    cached = new Map();
    /** Every siren on the console (exposed or not, minus excludeDevices), for the panic button and siren test. */
    sirenIds = new Set();
    /** Panic button, siren test and profile switches, when enabled. */
    extras = {};
    handlers = new Map();
    /** Open events (no `end` yet), by id. */
    events = new Map();
    /** Devices with an accessory but missing from the last complete device list: id → missing since (`clock` time). */
    missing = new Map();
    /** Monotonic: the system time of a small computer can jump after a power cut. */
    clock = () => performance.now();
    syncTimer;
    retryTimer;
    stopped = false;
    constructor(log, config, api) {
        this.log = log;
        this.api = api;
        this.cfg = { ...settings_1.DEFAULTS, ...config };
        // Spaces and line breaks around a pasted value are not part of it.
        for (const key of ['host', 'apiKey']) {
            if (typeof this.cfg[key] === 'string') {
                this.cfg[key] = this.cfg[key].trim();
            }
        }
        if (!this.cfg.host || !this.cfg.apiKey) {
            log.error('Missing "host" or "apiKey" in config: plugin disabled.');
            return;
        }
        if (!/^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?$/.test(String(this.cfg.host)) || !URL.canParse(`https://${this.cfg.host}`)) {
            log.error('"host" must be a valid IP address or host name, optionally with :port (no scheme, path or credentials): plugin disabled.');
            return;
        }
        if (!/^[\x21-\x7e]+$/.test(String(this.cfg.apiKey))) {
            log.error('"apiKey" contains a space, a line break or a character that no API key has: plugin disabled. Paste it again from Protect.');
            return;
        }
        if (this.cfg.tlsFingerprint && !/^([0-9A-Fa-f]{2}:?){31}[0-9A-Fa-f]{2}$/.test(String(this.cfg.tlsFingerprint).trim())) {
            log.error('"tlsFingerprint" must be a SHA-256 fingerprint (64 hex digits, colons optional): plugin disabled.');
            return;
        }
        if (this.cfg.alarmBackend === 'legacy' && (!this.cfg.username || !this.cfg.password)) {
            log.error('alarmBackend "legacy" needs "username" and "password" (local Super Admin, no MFA): plugin disabled.');
            return;
        }
        if (this.cfg.panicWebhookId && !/^[A-Za-z0-9_-]{1,128}$/.test(String(this.cfg.panicWebhookId).trim())) {
            log.error('"panicWebhookId" must be the ID of an Alarm Manager webhook trigger (letters, digits, - and _): panic button disabled.');
            this.cfg.panicSwitch = false;
        }
        // Upper limits: a timer longer than 24.8 days would fire at once, again and again.
        for (const [key, min, max] of [['refreshInterval', 60, 86_400], ['momentaryResetSeconds', 5, 3_600]]) {
            const n = Number(this.cfg[key]);
            if (!Number.isFinite(n) || n < min || n > max) {
                log.warn(`"${key}" must be a number of seconds, from ${min} to ${max}: using ${settings_1.DEFAULTS[key]}.`);
                this.cfg[key] = settings_1.DEFAULTS[key];
            }
            else {
                this.cfg[key] = n;
            }
        }
        const exclude = this.cfg.excludeDevices;
        if (exclude != null && (!Array.isArray(exclude) || exclude.some((x) => typeof x !== 'string'))) {
            log.warn('"excludeDevices" must be a list of IDs, MAC addresses or names: ignored.');
            this.cfg.excludeDevices = [];
        }
        if (this.cfg.exposeSirens && (0, devices_1.sirenDuration)(this.cfg.sirenDuration) !== Number(this.cfg.sirenDuration)) {
            log.warn(`"sirenDuration" must be 5, 10, 20 or 30 s: using ${(0, devices_1.sirenDuration)(this.cfg.sirenDuration)} s.`);
        }
        api.on('didFinishLaunching', () => {
            this.start().catch((err) => log.error(`Startup failed: ${err.message}`));
        });
        api.on('shutdown', () => this.stop());
    }
    get config() {
        return this.cfg;
    }
    configureAccessory(accessory) {
        accessory.context.live = false;
        this.cached.set(accessory.UUID, accessory);
        (0, devices_1.restoreFirmware)(this.api, accessory);
    }
    async start() {
        const { host, apiKey, verifySsl, tlsFingerprint } = this.cfg;
        this.client = new client_1.ProtectClient({ host, apiKey, verifySsl: !!verifySsl, tlsFingerprint, log: this.log });
        this.backend =
            this.cfg.alarmBackend === 'legacy'
                ? new client_1.LegacyAlarmBackend(this.client, this.cfg.username, this.cfg.password, this.log)
                : new client_1.PublicAlarmBackend(this.client, this.log);
        this.controller = new alarm_controller_1.AlarmController(this.backend, {
            mapping: this.cfg.profiles ?? {},
            unmappedMode: this.cfg.unmappedProfileMode,
            triggerOnEntryDelay: this.cfg.triggerOnEntryDelay,
            log: this.log,
        });
        // Before any connection: until the console answers, these show "No Response" instead of cached values.
        this.setupSecuritySystem();
        this.setupExtras();
        await this.secureConnection();
        if (this.stopped) {
            return;
        }
        await this.readConsoleInfo(true);
        this.security.setConsoleInfo(this.consoleInfo);
        await this.controller.start();
        this.client.on('device', (msg) => this.onDeviceMessage(msg));
        this.client.on('event', (msg) => this.onEventMessage(msg));
        let eventsSeen = false;
        this.client.on('eventsSocket', () => {
            if (eventsSeen) {
                this.handlers.forEach((h) => h.eventsInterrupted());
                this.resync(); // reads the current state of the sensors
            }
            eventsSeen = true;
        });
        this.client.on('devicesSocket', (up) => {
            if (up) {
                this.resync();
                // Protect restarts after an update: pick up the new version.
                void this.readConsoleInfo(false).then(() => {
                    this.security?.setConsoleInfo(this.consoleInfo);
                    this.handlers.forEach((h) => h.refreshFirmware());
                }).catch((err) => this.log.error(`Console information not updated: ${err.message}`));
            }
        });
        await this.syncDevices();
        this.client.startSockets();
        this.syncTimer = setInterval(() => this.resync(), this.cfg.refreshInterval * 1000);
    }
    /**
     * Checks the pinned certificate, again and again until it succeeds: the console may still be
     * booting. Nothing is sent to the console before that. Each different error is logged once.
     */
    async secureConnection() {
        let lastError;
        for (let delay = RETRY_MIN_MS; !this.stopped; delay = Math.min(delay * 2, RETRY_MAX_MS)) {
            try {
                await this.client.secureTransport();
                return;
            }
            catch (err) {
                const { message } = err;
                this.log[message === lastError ? 'debug' : 'error'](`${message} Retrying until it succeeds.`);
                lastError = message;
            }
            await new Promise((resolve) => (this.retryTimer = setTimeout(resolve, delay)));
        }
    }
    /** Protect version (`/v1/meta/info`) and NVR MAC (`/v1/nvrs`). Never throws: missing pieces stay undefined. */
    async readConsoleInfo(startup) {
        const { host } = this.cfg;
        const [meta, nvr] = await Promise.allSettled([this.client.metaInfo(), this.client.nvrInfo()]);
        const version = meta.status === 'fulfilled' ? meta.value?.applicationVersion : undefined;
        const mac = nvr.status === 'fulfilled' ? nvr.value?.mac : undefined;
        this.consoleInfo = { version: version ?? this.consoleInfo?.version, mac: mac ?? this.consoleInfo?.mac };
        if (!startup) {
            return;
        }
        if (meta.status === 'rejected') {
            this.log.error(`Cannot reach the Protect integration API: ${meta.reason?.message}`);
            return;
        }
        this.log.info(`Connected to UniFi Protect ${version ?? '(unknown version)'} on ${host}`);
        if (nvr.status === 'rejected') {
            this.log.debug(`GET /v1/nvrs failed, serial number falls back to the host: ${nvr.reason?.message}`);
        }
        if (this.cfg.alarmBackend === 'public' && version && olderThan(version, '7.4.0')) {
            this.log.warn('Protect < 7.4 does not expose the global Alarm Manager in the official API. Update Protect, or set alarmBackend to "legacy".');
        }
    }
    stop() {
        this.stopped = true;
        clearTimeout(this.retryTimer);
        clearInterval(this.syncTimer);
        this.controller?.stop();
        this.client?.stopSockets();
    }
    uuid(id) {
        return this.api.hap.uuid.generate(`${settings_1.PLUGIN_NAME}:${id}`);
    }
    getOrCreate(id, name, category) {
        const uuid = this.uuid(id);
        let acc = this.cached.get(uuid);
        if (!acc) {
            acc = new this.api.platformAccessory(name, uuid, category);
            acc.context.id = id;
            this.api.registerPlatformAccessories(settings_1.PLUGIN_NAME, settings_1.PLATFORM_NAME, [acc]);
            this.cached.set(uuid, acc);
            this.log.info(`Added "${name}"`);
        }
        acc.context.live = true;
        return acc;
    }
    setupSecuritySystem() {
        const acc = this.getOrCreate(`alarm-v2:${this.cfg.host}`, this.cfg.securitySystemName, 11 /* this.api.hap.Categories.SECURITY_SYSTEM */);
        this.security = new security_system_1.SecuritySystemAccessory(this, acc, this.controller);
    }
    /** Optional accessories; when disabled, they are not marked live and pruneCache removes them. */
    setupExtras() {
        const host = this.cfg.host;
        if (this.cfg.panicSwitch) {
            this.extras.panic = new extras_1.PanicAccessory(this, this.getOrCreate(`panic:${host}`, 'Panic', 8 /* SWITCH */));
            this.log.info(`Panic button: ${this.cfg.panicWebhookId ? 'Alarm Manager webhook' : 'plays every siren'}`);
        }
        if (this.cfg.sirenTestSwitch) {
            this.extras.sirenTest = new extras_1.SirenTestAccessory(this, this.getOrCreate(`siren-test:${host}`, 'Siren test', 8 /* SWITCH */));
        }
        if (this.cfg.profileSwitches) {
            this.extras.profiles = new extras_1.ProfileSwitchesAccessory(this, this.getOrCreate(`profiles:${host}`, 'Arm profiles', 8 /* SWITCH */), this.controller);
        }
    }
    /* ---------------------------------------------------------------------- */
    /* Devices                                                                */
    /* ---------------------------------------------------------------------- */
    excluded(d) {
        const list = (this.cfg.excludeDevices ?? []).map((s) => s.trim().toLowerCase());
        return list.includes(d.id.toLowerCase()) || (!!d.name && list.includes(d.name.toLowerCase())) || (!!d.mac && list.includes(d.mac.toLowerCase()));
    }
    wants(d) {
        if (this.excluded(d)) {
            return false;
        }
        switch (d.modelKey) {
            case 'sensor':
                return this.cfg.exposeSensors;
            case 'siren':
                return this.cfg.exposeSirens;
            case 'relay':
                return this.cfg.exposeRelays;
            case 'linkstation':
                return this.cfg.exposeAlarmHubZones && !!d.isAlarmHub;
            default:
                return false; // fobs drive Alarm Manager directly; their effect shows on the security system
        }
    }
    /** syncDevices() in the background: an unexpected answer must not stop Homebridge. */
    resync() {
        this.syncDevices().catch((err) => this.log.error(`Device update failed: ${err.message}`));
    }
    async syncDevices() {
        let devices;
        try {
            devices = await this.client.listDevices();
        }
        catch (err) {
            this.log.error(`Device list failed: ${err.message}`);
            return;
        }
        this.sirenIds = new Set(devices.filter((d) => d.modelKey === 'siren' && !this.excluded(d)).map((d) => d.id));
        const listed = new Set(devices.map((d) => d.id));
        const seen = new Set();
        for (const d of devices) {
            const wasMissing = this.missing.delete(d.id);
            if (!this.wants(d)) {
                continue;
            }
            seen.add(d.id);
            const existing = this.handlers.get(d.id);
            if (existing) {
                // Back in the list: forget the "offline" state set below, even if this answer has no state.
                existing.update(wasMissing ? { state: undefined, ...d } : d);
            }
            else {
                this.addDevice(d);
            }
        }
        for (const [id, h] of this.handlers) {
            if (seen.has(id) || this.client.unavailableFamilies?.has(h.accessory.context.modelKey)) {
                continue;
            }
            if (listed.has(id) || this.goneForGood(id, h.name)) {
                this.removeDevice(id, h);
            }
            else if (h.online) {
                h.update({ state: 'DISCONNECTED' }); // its last known state may be wrong by now
            }
        }
        this.pruneCache(listed);
        this.updateHealth();
    }
    /**
     * True once a device has been missing from every complete list for an hour. One valid answer can be
     * incomplete (console still starting), and removing an accessory loses its room and automations.
     */
    goneForGood(id, name) {
        const since = this.missing.get(id);
        if (since === undefined) {
            this.missing.set(id, this.clock());
            this.log.warn(`"${cleanText(name)}" is missing from the console's device list: its accessory is kept, and removed if this lasts an hour.`);
            return false;
        }
        return this.clock() - since >= MISSING_MS;
    }
    addDevice(d) {
        const name = d.name || d.marketName || d.type || d.modelKey;
        if (this.cfg.debug) {
            this.log.info(`[device] ${d.modelKey} ${d.id} ${JSON.stringify(d)}`);
        }
        let handler;
        switch (d.modelKey) {
            case 'sensor':
                handler = new devices_1.SensorAccessory(this, this.getOrCreate(d.id, name, 10 /* this.api.hap.Categories.SENSOR */), d);
                break;
            case 'siren':
                handler = new devices_1.SirenAccessory(this, this.getOrCreate(d.id, name, 8 /* this.api.hap.Categories.SWITCH */), d);
                break;
            case 'relay':
                handler = new devices_1.RelayAccessory(this, this.getOrCreate(d.id, name, 8 /* this.api.hap.Categories.SWITCH */), d);
                break;
            case 'linkstation':
                handler = new devices_1.AlarmHubAccessory(this, this.getOrCreate(d.id, name, 11 /* this.api.hap.Categories.SECURITY_SYSTEM */), d);
                break;
        }
        if (handler) {
            handler.accessory.context.modelKey = d.modelKey;
            this.handlers.set(d.id, handler);
        }
    }
    removeDevice(id, handler) {
        this.handlers.delete(id);
        this.missing.delete(id);
        const acc = handler?.accessory ?? this.cached.get(this.uuid(id));
        if (acc) {
            this.log.info(`Removed "${acc.displayName}"`);
            this.api.unregisterPlatformAccessories(settings_1.PLUGIN_NAME, settings_1.PLATFORM_NAME, [acc]);
            this.cached.delete(acc.UUID);
        }
    }
    /**
     * Cached accessories that no longer match anything on the console. Only call it after a complete
     * device list (`listed`: the ids in it): removing an accessory loses its room and its automations in Home.
     */
    pruneCache(listed) {
        const stale = [...this.cached.values()].filter((a) => {
            if (a.context.live || this.maybeUnavailable(a)) {
                return false;
            }
            const { id } = a.context;
            // Made by the plugin and turned off, or a device the settings hide: remove it now.
            return !id || String(id).includes(':') || listed.has(id) || this.goneForGood(id, a.displayName);
        });
        if (stale.length) {
            this.log.info(`Removing ${stale.length} stale accessor${stale.length > 1 ? 'ies' : 'y'}`);
            this.api.unregisterPlatformAccessories(settings_1.PLUGIN_NAME, settings_1.PLATFORM_NAME, stale);
            stale.forEach((a) => {
                this.cached.delete(a.UUID);
                this.missing.delete(a.context.id);
            });
        }
    }
    /** The console has no endpoint (404) for this accessory's device family: it may still exist. */
    maybeUnavailable(accessory) {
        const { id, modelKey } = accessory.context;
        const families = [...(this.client?.unavailableFamilies ?? [])].filter((k) => k !== 'fob'); // never exposed
        if (String(id).includes(':')) {
            return false; // made by the plugin (alarm, panic button...), not a device
        }
        // Cached by 0.6.7 or older: family not recorded.
        return modelKey ? families.includes(modelKey) : families.length > 0;
    }
    onDeviceMessage(msg) {
        const item = msg.item;
        const id = item.id;
        if (this.cfg.debug) {
            this.log.info(`[ws devices] ${msg.type} ${item.modelKey} ${id} ${JSON.stringify(item)}`);
        }
        const handler = this.handlers.get(id);
        if (item.modelKey === 'siren') {
            if (msg.type === 'remove') {
                this.sirenIds.delete(id);
            }
            else if (msg.type === 'add' && !this.excluded(item)) {
                this.sirenIds.add(id);
            }
        }
        if (msg.type === 'remove') {
            if (handler) {
                this.removeDevice(id, handler);
                this.updateHealth();
            }
            return;
        }
        if (handler) {
            const { id: _id, modelKey: _mk, ...patch } = item;
            handler.update(patch);
        }
        else if (msg.type === 'add' && this.wants(item)) {
            this.addDevice(item);
        }
        this.updateHealth();
    }
    onEventMessage(msg) {
        const ev = this.trackEvent(msg);
        if (!ev) {
            return;
        }
        if (this.cfg.debug) {
            this.log.info(`[ws events] ${msg.type} ${ev.type} device=${ev.device} end=${ev.end ?? '-'} ${JSON.stringify(ev.metadata ?? {})}`);
        }
        if (ev.device) {
            this.handlers.get(ev.device)?.onEvent(ev);
        }
    }
    /**
     * "add" frames carry the whole event; "update" frames only the fields that changed (usually
     * `end`). Keep open events so an update can be matched to its type and device.
     */
    trackEvent(msg) {
        const item = msg.item;
        if (!item || item.modelKey !== 'event' || typeof item.id !== 'string') {
            return undefined;
        }
        if (msg.type === 'remove') {
            const open = this.events.get(item.id);
            this.events.delete(item.id);
            return open && { ...open, end: Date.now() }; // over: an alarm must not stay on
        }
        const known = this.events.get(item.id);
        const ev = known ? { ...known, ...item, metadata: { ...(known.metadata ?? {}), ...(item.metadata ?? {}) } } : item;
        if (!ev.type) {
            return undefined; // update for an event that started before we connected
        }
        if (ev.end != null) {
            this.events.delete(item.id);
        }
        else {
            this.events.delete(item.id); // re-insert: Map keeps insertion order, oldest first
            this.events.set(item.id, ev);
            while (this.events.size > MAX_OPEN_EVENTS) {
                // Keep smoke and CO alarms when possible: their end frame has no type of its own.
                const oldest = [...this.events.values()].find((e) => e.type !== 'sensorAlarm');
                this.events.delete(oldest?.id ?? this.events.keys().next().value);
            }
        }
        return ev;
    }
    /**
     * Device health: tampering always reaches the security system (StatusTampered); with
     * `offlineDeviceFault`, an offline device shows as a fault on it. With `deviceHealth`, each
     * change (offline / back online, low battery, tampering) is logged once.
     */
    updateHealth() {
        let tampered = false;
        let offline = false;
        for (const h of this.handlers.values()) {
            const now = h.health();
            tampered ||= now.tampered;
            offline ||= !now.online;
            if (this.cfg.deviceHealth) {
                this.logHealth(h, now);
            }
        }
        this.security?.setTampered(tampered);
        this.security?.setDeviceFault?.(!!this.cfg.offlineDeviceFault && offline);
    }
    logHealth(h, now) {
        const name = cleanText(h.name);
        const prev = h.lastHealth;
        h.lastHealth = now;
        const checks = [
            [!now.online, prev && !prev.online, 'offline', 'back online'],
            [now.lowBattery, prev?.lowBattery, 'low battery', 'battery OK'],
            [now.tampered, prev?.tampered, 'tampering detected', 'tampering cleared'],
        ];
        for (const [bad, wasBad, badMsg, goodMsg] of checks) {
            if (bad && !wasBad) {
                this.log.warn(`${name}: ${badMsg}`);
            }
            else if (!bad && wasBad) {
                this.log.info(`${name}: ${goodMsg}`);
            }
        }
    }
}
exports.UniFiProtectAlarmPlatform = UniFiProtectAlarmPlatform;
/** Device names come from the console: no control characters (forged log lines) in the log. */
function cleanText(text) {
    return String(text).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
}
function olderThan(version, ref) {
    const a = version.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
    const b = ref.split('.').map((n) => parseInt(n, 10));
    for (let i = 0; i < b.length; i++) {
        if ((a[i] ?? 0) !== b[i]) {
            return (a[i] ?? 0) < b[i];
        }
    }
    return false;
}
