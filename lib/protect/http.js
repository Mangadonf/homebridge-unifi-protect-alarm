"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.HttpError = void 0;
exports.request = request;
const node_https_1 = __importDefault(require("node:https"));
const node_http_1 = __importDefault(require("node:http"));
class HttpError extends Error {
    status;
    body;
    constructor(message, status, body) {
        super(message);
        this.status = status;
        this.body = body;
    }
}
exports.HttpError = HttpError;
const MAX_BODY_BYTES = 16 * 1024 * 1024;
/** Minimal JSON-over-HTTPS client (no dependency, works with self-signed console certs). */
function request(opts) {
    const url = new URL(opts.url);
    const payload = opts.body === undefined ? undefined : Buffer.from(JSON.stringify(opts.body));
    const lib = url.protocol === 'http:' ? node_http_1.default : node_https_1.default;
    const headers = {
        Accept: 'application/json',
        ...opts.headers,
    };
    if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = String(payload.length);
    }
    return new Promise((resolve, reject) => {
        const req = lib.request({
            method: opts.method,
            hostname: url.hostname,
            port: url.port || undefined,
            path: url.pathname + url.search,
            headers,
            agent: opts.agent,
            timeout: opts.timeoutMs ?? 15_000,
        }, (res) => {
            // The connection was cut in the middle of the answer: without this, the promise would never settle.
            res.on('error', reject);
            const chunks = [];
            let size = 0;
            res.on('data', (c) => {
                size += c.length;
                if (size > MAX_BODY_BYTES) {
                    req.destroy(new Error(`response larger than ${MAX_BODY_BYTES} bytes`));
                    return;
                }
                chunks.push(c);
            });
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let body = undefined;
                if (text.length) {
                    try {
                        body = JSON.parse(text);
                    }
                    catch {
                        body = text;
                    }
                }
                resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
            });
        });
        req.on('timeout', () => req.destroy(new Error(`timeout after ${opts.timeoutMs ?? 15_000} ms`)));
        req.on('error', reject);
        if (payload) {
            req.write(payload);
        }
        req.end();
    });
}
