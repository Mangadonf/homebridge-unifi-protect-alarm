'use strict';
// Homebridge starts while the console is offline, then the console comes back.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { UniFiProtectAlarmPlatform } = require('../lib/platform');
const { ProtectClient } = require('../lib/protect/client');
const { hap, Service: S, Characteristic: C, FakeAccessory, HapStatusError, quietLog } = require('./helpers/fake-hap');
const P = require('./helpers/payloads');

const HOST = '192.0.2.1';
const fx = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', f));
const PIN = new crypto.X509Certificate(fx('a.crt')).fingerprint256;
const ARMED = [{ id: 'a', title: 'Away', state: 'armed' }, { id: 'n', title: 'Night', state: 'disarmed' }];

function makePlatform(config = {}) {
  const logs = [];
  const removed = [];
  const api = {
    hap,
    on() {},
    updatePlatformAccessories() {},
    platformAccessory: FakeAccessory,
    registerPlatformAccessories() {},
    unregisterPlatformAccessories: (_p, _n, accs) => removed.push(...accs.map((a) => a.context.id)),
  };
  const platform = new UniFiProtectAlarmPlatform(quietLog(logs), { host: HOST, apiKey: 'k', ...config }, api);
  const restore = (id, context = {}) => {
    const acc = new FakeAccessory(id, platform.uuid(id));
    acc.context = { id, live: true, ...context };
    platform.configureAccessory(acc);
    return acc;
  };
  return { platform, logs, removed, restore };
}

/** A console on 127.0.0.1; `routes` maps an API path to a body, or to an HTTP status. */
async function fakeConsole(routes, port = 0, cert = 'a') {
  const requests = [];
  const srv = https.createServer({ key: fx(`${cert}.key`), cert: fx(`${cert}.crt`) }, (req, res) => {
    requests.push(req.url);
    const answer = routes[req.url.replace('/proxy/protect/integration', '')] ?? [];
    res.statusCode = typeof answer === 'number' ? answer : 200;
    res.end(typeof answer === 'number' ? '' : JSON.stringify(answer));
  });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  return { srv, requests, port: srv.address().port, close: () => { srv.closeAllConnections(); srv.close(); } };
}

const until = async (check) => {
  for (let i = 0; i < 500 && !check(); i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(check(), 'timed out');
};
const noResponse = (fn) => assert.throws(fn, (e) => e instanceof HapStatusError && e.hapStatus === -70402);

test('a failed device list removes nothing; the next good answer removes what is really gone', async () => {
  const { platform, removed, restore } = makePlatform();
  restore('sensor1');
  restore('gone');
  let answer = async () => { throw new Error('connect ECONNREFUSED'); };
  platform.client = { listDevices: () => answer() };
  await platform.syncDevices();
  assert.deepEqual(removed, []);
  answer = async () => [P.entrySensor()];
  await platform.syncDevices();
  assert.deepEqual(removed, ['gone']);
  assert.ok(platform.handlers.has('sensor1'));
});

test('a 404 for one family keeps the devices of that family, cached or live', async () => {
  const { platform, removed, restore } = makePlatform();
  platform.client = { listDevices: async () => [P.siren(), P.entrySensor()] };
  await platform.syncDevices();
  restore('oldSensor', { modelKey: 'sensor' });
  restore('oldSiren', { modelKey: 'siren' });
  restore('unknownFamily');
  restore(`panic:${HOST}`);
  platform.client = { listDevices: async () => [], unavailableFamilies: new Set(['sensor', 'fob']) };
  await platform.syncDevices();
  assert.deepEqual(removed.sort(), ['oldSiren', `panic:${HOST}`, 'siren1']);
  // Accessories without a family date from 0.6.7 or older, before buttons were exposed: a console without fobs does not block their cleanup.
  platform.client = { listDevices: async () => [], unavailableFamilies: new Set(['fob']) };
  await platform.syncDevices();
  assert.deepEqual(removed.sort(), ['oldSensor', 'oldSiren', `panic:${HOST}`, 'sensor1', 'siren1', 'unknownFamily']);
});

test('an answer that is not a list is an error, not an empty list', async () => {
  const c = new ProtectClient({ host: HOST, apiKey: 'k', verifySsl: false, log: quietLog([]) });
  for (const body of [undefined, null, '<html>starting</html>', {}]) {
    c.call = async () => body;
    await assert.rejects(c.listDevices(), /not a list/);
  }
  const { PublicAlarmBackend } = require('../lib/protect/client');
  await assert.rejects(new PublicAlarmBackend(c, quietLog([])).listProfiles(), /not a list/);
});

test('console offline at startup, pinned certificate: No Response, nothing removed, then recovers by itself', async (t) => {
  // Reserve a port, then leave it closed: connection refused.
  const probe = await fakeConsole({});
  const { port } = probe;
  probe.close();
  const { platform, logs, removed, restore } = makePlatform({ host: `127.0.0.1:${port}`, tlsFingerprint: PIN, profileSwitches: true });
  t.after(() => platform.stop());
  restore('sensor1');
  const profiles = restore(`profiles:127.0.0.1:${port}`);
  const cachedSwitch = profiles.addService(S.Switch, 'Away', 'profile-a');
  const alarm = restore(`alarm-v2:127.0.0.1:${port}`);
  const svc = alarm.addService(S.SecuritySystem, 'Alarm');
  const target = svc.getCharacteristic(C.SecuritySystemTargetState);
  target.props = { validValues: [1, 2, 3] };

  const started = platform.start();
  await until(() => logs.some(([l, m]) => l === 'error' && /cannot read the console certificate.*Retrying/.test(m)));
  const current = svc.getCharacteristic(C.SecuritySystemCurrentState);
  noResponse(() => current.getHandler());
  noResponse(() => target.getHandler());
  noResponse(() => cachedSwitch.getCharacteristic(C.On).getHandler());
  assert.equal(svc.get(C.StatusFault), 1);
  assert.deepEqual(target.props.validValues, [1, 2, 3], 'cached modes are kept');
  await assert.rejects(target.setHandler(3), HapStatusError, '"Off" must not look accepted');
  assert.deepEqual(removed, []);

  const con = await fakeConsole({ '/v1/external/arm-profiles': ARMED, '/v1/sensors': [P.entrySensor()], '/v1/meta/info': { applicationVersion: '7.4.119' } }, port);
  t.after(() => con.close());
  await started; // retries after 5 s
  assert.equal(current.getHandler(), 1);
  assert.equal(current.notified, 1, 'Home is told, even if the value did not change');
  assert.equal(target.getHandler(), 1);
  assert.equal(cachedSwitch.getCharacteristic(C.On).getHandler(), true);
  assert.equal(profiles.getServiceById(S.Switch, 'profile-a'), cachedSwitch);
  assert.equal(svc.get(C.StatusFault), 0);
  assert.ok(platform.handlers.has('sensor1'));
  assert.deepEqual(removed, []);
  assert.equal(logs.filter(([l, m]) => l === 'info' && m.startsWith('Security system modes')).length, 1);
});

test('wrong certificate at startup: retries without ever sending a request', async (t) => {
  const con = await fakeConsole({}, 0, 'b');
  t.after(() => con.close());
  const { platform, logs } = makePlatform({ host: `127.0.0.1:${con.port}`, tlsFingerprint: PIN, panicSwitch: true, panicWebhookId: 'hook' });
  void platform.start();
  await until(() => logs.some(([l, m]) => l === 'error' && /fingerprint mismatch/.test(m)));
  // Even an action from Home must not reach a console that was not verified.
  const panic = platform.extras.panic.service.getCharacteristic(C.On);
  await assert.rejects(panic.setHandler(true), HapStatusError);
  platform.extras.panic.off();
  await assert.rejects(platform.client.metaInfo());
  platform.stop();
  assert.deepEqual(con.requests, []);
});

test('a websocket update before the first full read does not reveal a partial state', async () => {
  const { AlarmController } = require('../lib/alarm-controller');
  const { EventEmitter } = require('node:events');
  let answer = async () => { throw new Error('HTTP 502'); };
  const backend = Object.assign(new EventEmitter(), { listProfiles: () => answer(), start() {}, stop() {} });
  const c = new AlarmController(backend, { mapping: {}, unmappedMode: 'away', triggerOnEntryDelay: false, log: quietLog([]) });
  await c.refresh();
  assert.equal(c.state.known, false);
  answer = async () => ARMED;
  backend.emit('partial', { id: 'n', title: 'Night', state: 'disarmed' });
  assert.equal(c.state.known, false);
  await until(() => c.state.known);
  assert.equal(c.state.current, 1);
  c.stop();
  // Once known, a later failure keeps the last state and reports a fault.
  answer = async () => { throw new Error('HTTP 502'); };
  await c.refresh();
  assert.deepEqual([c.state.known, c.state.current, c.state.fault], [true, 1, true]);
});
