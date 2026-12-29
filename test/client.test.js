'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { ProtectClient } = require('../lib/protect/client');

test('spaces calls out and retries on HTTP 429', async () => {
  const times = [];
  let n = 0;
  const srv = http.createServer((req, res) => {
    times.push(Date.now());
    n++;
    if (n === 2) {
      res.writeHead(429);
      res.end('{}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('[]');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const c = new ProtectClient({ host: 'x', apiKey: 'k', verifySsl: false, log: quiet });
  c.agent = undefined;
  c.base = `http://127.0.0.1:${srv.address().port}`;
  // Measure when the client is allowed to send (the time the throttle records),
  // not when the server receives or when the caller resumes: both add runner jitter.
  const sent = [];
  const throttle = c.throttle.bind(c);
  c.throttle = async () => {
    await throttle();
    sent.push(c.lastCallAt);
  };
  const results = await Promise.all([1, 2, 3, 4, 5].map(() => c.call('GET', '/v1/sensors')));
  srv.close();
  assert.equal(results.length, 5);
  assert.equal(times.length, 6); // 5 calls + 1 retry
  assert.equal(sent.length, 6);
  const gaps = sent.slice(1).map((t, i) => t - sent[i]);
  assert.ok(Math.min(...gaps) >= 149, `min gap ${Math.min(...gaps)} ms`);
});

test('lists SuperLink devices, skips endpoints the console lacks, and sends siren/relay actions', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push([req.method, req.url, body]);
      const path = req.url.replace('/proxy/protect/integration', '');
      const reply = (status, data) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (path === '/v1/sensors') return reply(200, [{ id: 's1', name: 'Door' }]);
      if (path === '/v1/sirens') return reply(200, [{ id: 'si1', modelKey: 'siren' }]);
      if (path === '/v1/alarm-hubs') return reply(200, [{ id: 'h1', modelKey: 'linkstation', isAlarmHub: true }]);
      if (req.method === 'POST') return reply(200, {});
      return reply(404, { error: 'not found' });
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const c = new ProtectClient({ host: 'x', apiKey: 'k', verifySsl: false, log: quiet });
  c.agent = undefined;
  c.base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const devices = await c.listDevices();
    assert.deepEqual(devices.map((d) => [d.id, d.modelKey]), [['s1', 'sensor'], ['si1', 'siren'], ['h1', 'linkstation']]);
    await c.playSiren('si 1', 10);
    await c.stopSiren('si1');
    await c.setRelayOutput('r1', 2, true);
  } finally {
    srv.close();
  }
  const posts = seen.filter(([m]) => m === 'POST').map(([, url, body]) => [url.replace('/proxy/protect/integration', ''), body]);
  assert.deepEqual(posts, [
    ['/v1/sirens/si%201/play', '{"duration":10}'],
    ['/v1/sirens/si1/stop', ''],
    ['/v1/relays/r1/outputs/2/activate', '{"state":"on"}'],
  ]);
});

test('decodeUpdatePacket: a deflated frame larger than 16 MB is refused', () => {
  const { decodeUpdatePacket: decode } = require('../lib/protect/client');
  const bomb = require('node:zlib').deflateSync(Buffer.alloc(17 * 1024 * 1024));
  const header = Buffer.alloc(8);
  header.writeUInt8(1, 0);
  header.writeUInt8(3, 1);
  header.writeUInt8(1, 2);
  header.writeUInt32BE(bomb.length, 4);
  require('node:assert/strict').throws(() => decode(Buffer.concat([header, bomb])), RangeError);
});

test('an answer cut in the middle is an error: the request does not wait forever', async (t) => {
  const { request } = require('../lib/protect/http');
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-length': 1000 });
    res.write('[');
    setTimeout(() => res.socket.destroy(), 20);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  await assert.rejects(request({ method: 'GET', url: `http://127.0.0.1:${srv.address().port}/` }), { code: 'ECONNRESET' });
});
