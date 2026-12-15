'use strict';
// TLS pinning: the console certificate is self-signed (like UniFi OS consoles).
const test = require('node:test');
const assert = require('node:assert');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ProtectClient, splitHost, normaliseFingerprint } = require('../lib/protect/client');

const fx = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', f));
const fp = (crt) => new crypto.X509Certificate(crt).fingerprint256;
const log = { info() {}, warn() {}, error() {}, debug() {} };

function server(name) {
  const seen = [];
  const srv = https.createServer({ key: fx(`${name}.key`), cert: fx(`${name}.crt`) }, (req, res) => {
    seen.push(req.headers['x-api-key']);
    res.setHeader('Content-Type', 'application/json');
    res.end('{"applicationVersion":"7.4.114"}');
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, seen, host: `127.0.0.1:${srv.address().port}` })));
}

test('pinned certificate: requests succeed and are re-verified', async () => {
  const { srv, seen, host } = await server('a');
  const c = new ProtectClient({ host, apiKey: 'secret', verifySsl: false, tlsFingerprint: fp(fx('a.crt')), log });
  await c.secureTransport();
  const info = await c.metaInfo();
  assert.strictEqual(info.applicationVersion, '7.4.114');
  assert.deepStrictEqual(seen, ['secret']);
  c.agent.destroy();
  srv.close();
});

test('wrong certificate: startup fails and the API key is never sent', async () => {
  const { srv, seen, host } = await server('b');
  const c = new ProtectClient({ host, apiKey: 'secret', verifySsl: false, tlsFingerprint: fp(fx('a.crt')), log });
  await assert.rejects(c.secureTransport(), /fingerprint mismatch/);
  assert.deepStrictEqual(seen, []);
  c.agent.destroy();
  srv.close();
});

test('certificate swapped after startup: connection refused before any request', async () => {
  const a = await server('a');
  const c = new ProtectClient({ host: a.host, apiKey: 'secret', verifySsl: false, tlsFingerprint: fp(fx('a.crt')), log });
  await c.secureTransport();
  c.agent.destroy();
  a.srv.close();
  const port = Number(a.host.split(':')[1]);
  const seen = [];
  const b = https.createServer({ key: fx('b.key'), cert: fx('b.crt') }, (req, res) => { seen.push(req.headers['x-api-key']); res.end('{}'); });
  await new Promise((r) => b.listen(port, '127.0.0.1', r));
  await assert.rejects(c.metaInfo());
  assert.deepStrictEqual(seen, []);
  c.agent.destroy();
  b.close();
});

test('no pin: warns with the fingerprint to use', async () => {
  const { srv, host } = await server('a');
  const warnings = [];
  const c = new ProtectClient({ host, apiKey: 'k', verifySsl: false, log: { ...log, warn: (m) => warnings.push(m) } });
  await c.secureTransport();
  assert.match(warnings[0], new RegExp(fp(fx('a.crt'))));
  c.agent.destroy();
  srv.close();
});

test('helpers', () => {
  assert.deepStrictEqual(splitHost('192.168.0.1'), { hostname: '192.168.0.1', port: 443 });
  assert.deepStrictEqual(splitHost('unvr.local:7443'), { hostname: 'unvr.local', port: 7443 });
  assert.deepStrictEqual(splitHost('[fe80::1]:8443'), { hostname: 'fe80::1', port: 8443 });
  assert.strictEqual(normaliseFingerprint('aa:bb'), 'AABB');
});

test('no pin and no certificate: still warns that TLS is not verified', async () => {
  const srv = require('node:net').createServer((s) => s.destroy());
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const warnings = [];
  const c = new ProtectClient({ host: `127.0.0.1:${srv.address().port}`, apiKey: 'k', verifySsl: false, log: { ...log, warn: (m) => warnings.push(m) } });
  await c.secureTransport();
  assert.match(warnings[0], /NOT verified/);
  c.agent.destroy();
  srv.close();
});
