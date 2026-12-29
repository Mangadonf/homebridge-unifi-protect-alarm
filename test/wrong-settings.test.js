'use strict';
// A typing mistake in the settings must never stop Homebridge.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { UniFiProtectAlarmPlatform } = require('../lib/platform');
const { ReconnectingSocket } = require('../lib/protect/ws');
const { hap, quietLog } = require('./helpers/fake-hap');

function errorsFor(config) {
  const logs = [];
  const listeners = [];
  const api = { hap, on: (event) => listeners.push(event) };
  new UniFiProtectAlarmPlatform(quietLog(logs), { host: '192.0.2.1', apiKey: 'k', ...config }, api);
  return { errors: logs.filter(([l]) => l === 'error').map(([, m]) => m), warnings: logs.filter(([l]) => l === 'warn').map(([, m]) => m), enabled: listeners.includes('didFinishLaunching') };
}

test('a host that is not a valid address disables the plugin with an error', () => {
  for (const host of ['192.168.1.300', '1.2.3.4.5', '192.168.1.1:99999', '[1:2]', 'https://192.168.1.1', 'user@host']) {
    const { errors, enabled } = errorsFor({ host });
    assert.equal(enabled, false, host);
    assert.match(errors[0], /^"host" must be/, host);
  }
  for (const host of ['192.168.1.1', '192.168.1.1:7443', 'unvr.local', '[fe80::1]:443']) {
    assert.deepEqual([errorsFor({ host }).enabled, errorsFor({ host }).errors], [true, []], host);
  }
});

test('an API key that cannot be sent disables the plugin with an error, without showing the key', () => {
  for (const apiKey of ['secret\nkey', 'clé-secret', 'secret key']) {
    const { errors, enabled } = errorsFor({ apiKey });
    assert.equal(enabled, false);
    assert.match(errors[0], /^"apiKey" contains/);
    assert.doesNotMatch(errors[0], /secret/);
  }
});

test('spaces and line breaks around the host and the API key are ignored', () => {
  assert.deepEqual([errorsFor({ host: ' 192.0.2.1 ', apiKey: 'key\n' }).enabled, errorsFor({ host: ' 192.0.2.1 ', apiKey: 'key\n' }).errors], [true, []]);
});

test('timers too long for Node.js fall back to the default', () => {
  assert.match(errorsFor({ refreshInterval: 1e12 }).warnings[0], /"refreshInterval".*using 300/);
  assert.match(errorsFor({ momentaryResetSeconds: 1e12 }).warnings[0], /"momentaryResetSeconds".*using 30/);
});

test('a websocket that cannot be created is retried, not thrown', async () => {
  for (const [url, headers] of [['wss://192.168.1.300/', {}], ['wss://127.0.0.1:1/', { 'X-API-KEY': 'a\nb' }]]) {
    const logs = [];
    const s = new ReconnectingSocket({ name: 't', url: () => url, headers: async () => headers, log: quietLog(logs), backoffInitialMs: 60_000 });
    await s.connect(); // rejected before 0.6.13: an unhandled rejection stops Homebridge
    assert.match(logs[0][1], /websocket down \(cannot connect/);
    s.stop();
  }
});
