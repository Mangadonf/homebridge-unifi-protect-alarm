"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ReconnectingSocket = void 0;
const node_events_1 = require("node:events");
const ws_1 = __importDefault(require("ws"));
/**
 * A websocket that reconnects with exponential backoff and emits:
 *  - "message" (data: WebSocket.RawData, isBinary: boolean)
 *  - "connected" / "disconnected"
 */
class ReconnectingSocket extends node_events_1.EventEmitter {
    opts;
    ws;
    stopped = false;
    backoff;
    heartbeat;
    reconnectTimer;
    alive = true;
    connected = false;
    warned = false;
    constructor(opts) {
        super();
        this.opts = opts;
        this.backoff = opts.backoffInitialMs ?? 1_000;
    }
    start() {
        this.stopped = false;
        void this.connect();
    }
    stop() {
        this.stopped = true;
        clearTimeout(this.reconnectTimer);
        clearInterval(this.heartbeat);
        this.ws?.removeAllListeners();
        // Terminating a socket that is still connecting emits an error: unhandled, it would crash Homebridge.
        this.ws?.on('error', () => undefined);
        this.ws?.terminate();
        this.ws = undefined;
        this.setConnected(false);
    }
    async connect() {
        if (this.stopped) {
            return;
        }
        let headers;
        try {
            headers = await this.opts.headers();
        }
        catch (err) {
            this.drop(`authentication failed: ${err.message}`);
            return;
        }
        let ws;
        try {
            ws = new ws_1.default(this.opts.url(), { headers, agent: this.opts.agent, handshakeTimeout: 15_000, maxPayload: 16 * 1024 * 1024, followRedirects: false });
        }
        catch (err) {
            // An address or a header that cannot be used throws here: unhandled, it would stop Homebridge.
            this.drop(`cannot connect: ${err.message}`);
            return;
        }
        this.ws = ws;
        ws.on('open', () => {
            this.backoff = this.opts.backoffInitialMs ?? 1_000;
            this.alive = true;
            this.setConnected(true);
            clearInterval(this.heartbeat);
            this.heartbeat = setInterval(() => {
                if (!this.alive) {
                    ws.terminate();
                    return;
                }
                this.alive = false;
                ws.ping();
            }, this.opts.heartbeatMs ?? 60_000);
        });
        ws.on('pong', () => {
            this.alive = true;
        });
        ws.on('message', (data, isBinary) => {
            this.alive = true;
            try {
                this.emit('message', data, isBinary);
            }
            catch (err) {
                this.opts.log.error(`[${this.opts.name}] unexpected message from the console ignored: ${err.message}`);
            }
        });
        ws.on('unexpected-response', (_req, res) => {
            const status = res.statusCode ?? 0;
            if ((status === 401 || status === 403) && this.opts.onAuthRejected) {
                this.opts.onAuthRejected().catch(() => undefined);
            }
            ws.terminate();
            this.drop(`handshake rejected (HTTP ${status})`);
        });
        ws.on('error', (err) => this.drop(err.message));
        ws.on('close', () => this.drop('closed'));
    }
    drop(reason) {
        clearInterval(this.heartbeat);
        if (this.ws) {
            this.ws.removeAllListeners();
            this.ws.on('error', () => undefined);
            this.ws = undefined;
        }
        this.setConnected(false);
        if (this.stopped) {
            return;
        }
        if (!this.warned) {
            this.opts.log.warn(`[${this.opts.name}] websocket down (${reason}), retrying in ${Math.round(this.backoff / 1000)} s`);
            this.warned = true;
        }
        else {
            this.opts.log.debug(`[${this.opts.name}] websocket still down (${reason})`);
        }
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => void this.connect(), this.backoff);
        this.backoff = Math.min(this.backoff * 2, this.opts.backoffMaxMs ?? 300_000);
    }
    setConnected(value) {
        if (value === this.connected) {
            return;
        }
        this.connected = value;
        if (value) {
            if (this.warned) {
                this.opts.log.info(`[${this.opts.name}] websocket reconnected`);
            }
            this.warned = false;
            this.emit('connected');
        }
        else {
            this.emit('disconnected');
        }
    }
}
exports.ReconnectingSocket = ReconnectingSocket;
