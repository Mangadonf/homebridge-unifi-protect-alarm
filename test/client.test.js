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
  // Measure when the client is allowed to send, not when the server receives:
  // arrival times also include connection setup and runner jitter.
  const sent = [];
  const throttle = c.throttle.bind(c);
  c.throttle = async () => {
    await throttle();
    sent.push(Date.now());
  };
  const results = await Promise.all([1, 2, 3, 4, 5].map(() => c.call('GET', '/v1/sensors')));
  srv.close();
  assert.equal(results.length, 5);
  assert.equal(times.length, 6); // 5 calls + 1 retry
  assert.equal(sent.length, 6);
  const gaps = sent.slice(1).map((t, i) => t - sent[i]);
  assert.ok(Math.min(...gaps) >= 149, `min gap ${Math.min(...gaps)} ms`);
});
