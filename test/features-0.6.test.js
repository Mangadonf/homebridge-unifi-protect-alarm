'use strict';
// 0.6.0 features: panic button, siren test, profile switches, device health.
// The siren and webhook calls follow the official API (uiprotect models); NOT tested on real SuperLink hardware.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { UniFiProtectAlarmPlatform } = require('../lib/platform');
const { AlarmController } = require('../lib/alarm-controller');
const { PanicAccessory, SirenTestAccessory, ProfileSwitchesAccessory, safeName } = require('../lib/accessories/extras');
const { SecuritySystemAccessory } = require('../lib/accessories/security-system');
const { SensorAccessory } = require('../lib/accessories/devices');
const { hap, Service: S, Characteristic: C, FakeAccessory, HapStatusError, fakePlatform, quietLog } = require('./helpers/fake-hap');
const P = require('./helpers/payloads');

function fakeClient() {
  const calls = [];
  const rec = (name) => async (...args) => {
    calls.push([name, ...args]);
  };
  return { calls, playSiren: rec('play'), stopSiren: rec('stop'), testSiren: rec('test'), alarmWebhook: rec('webhook') };
}

function extra(Cls, cfg = {}, sirens = ['s1', 's2']) {
  const client = fakeClient();
  const platform = fakePlatform(cfg, client);
  platform.config = { host: '192.0.2.1', ...platform.cfg };
  platform.sirenIds = new Set(sirens);
  const acc = new FakeAccessory('X', 'uuid:x');
  const h = new Cls(platform, acc);
  return { platform, client, h, on: acc.getService(S.Switch).getCharacteristic(C.On) };
}

function makePlatform(config = {}) {
  const logs = [];
  const api = { hap, on() {}, platformAccessory: FakeAccessory, registerPlatformAccessories() {}, updatePlatformAccessories() {}, unregisterPlatformAccessories() {} };
  const platform = new UniFiProtectAlarmPlatform(quietLog(logs), { host: '192.0.2.1', apiKey: 'k', ...config }, api);
  return { platform, logs };
}

/* Panic button ------------------------------------------------------------- */

test('panic with a webhook ID fires the Alarm Manager webhook, then turns itself off', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, on } = extra(PanicAccessory, { panicWebhookId: ' abc123 ' });
  await on.setHandler(true);
  assert.deepEqual(client.calls, [['webhook', 'abc123']]);
  assert.equal(on.getHandler(), true);
  t.mock.timers.tick(1_000);
  assert.equal(on.value, false);
  assert.equal(on.getHandler(), false);
});

test('panic without a webhook plays every siren for sirenDuration; off never stops them', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, on } = extra(PanicAccessory, { sirenDuration: 10 });
  await on.setHandler(true);
  assert.deepEqual(client.calls, [['play', 's1', 10], ['play', 's2', 10]]);
  t.mock.timers.tick(5_000);
  assert.equal(on.getHandler(), true); // still playing
  // A switch needs no authentication: turning it off must not silence the alarm.
  await on.setHandler(false);
  assert.equal(client.calls.length, 2);
  assert.equal(on.value, false);
});

test('panic with neither webhook nor siren is a HomeKit error', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { on, platform } = extra(PanicAccessory, {}, []);
  await assert.rejects(on.setHandler(true), HapStatusError);
  assert.ok(platform.logs.some(([l, m]) => l === 'error' && m.includes('no siren')));
});

test('an invalid panicWebhookId disables the panic button', () => {
  const { platform, logs } = makePlatform({ panicSwitch: true, panicWebhookId: '../nvrs' });
  assert.equal(platform.config.panicSwitch, false);
  assert.ok(logs.some(([l, m]) => l === 'error' && m.includes('panicWebhookId')));
});

/* Siren test --------------------------------------------------------------- */

test('siren test plays the 5 s test sound on every siren', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, on } = extra(SirenTestAccessory);
  await on.setHandler(true);
  assert.deepEqual(client.calls, [['test', 's1'], ['test', 's2']]);
  t.mock.timers.tick(4_999);
  assert.equal(on.getHandler(), true);
  t.mock.timers.tick(1);
  assert.equal(on.value, false);
});

test('siren test failure is a HomeKit error', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, on } = extra(SirenTestAccessory);
  client.testSiren = async () => {
    throw new Error('HTTP 500');
  };
  await assert.rejects(on.setHandler(true), HapStatusError);
});

test('sirens are tracked even when not exposed, minus excluded ones', async () => {
  const { platform } = makePlatform({ exposeSirens: false, excludeDevices: ['Garage siren'] });
  platform.client = { listDevices: async () => [P.siren(), P.siren({ id: 's2', name: 'Garage siren' }), P.entrySensor()] };
  await platform.syncDevices();
  assert.deepEqual([...platform.sirenIds], ['siren1']);
  platform.onDeviceMessage({ type: 'add', item: P.siren({ id: 's3', name: 'New' }) });
  platform.onDeviceMessage({ type: 'remove', item: { id: 'siren1', modelKey: 'siren' } });
  assert.deepEqual([...platform.sirenIds], ['s3']);
});

/* Profile switches --------------------------------------------------------- */

class Backend extends EventEmitter {
  constructor(list) {
    super();
    this.list = list;
    this.socketConnected = true;
    this.calls = [];
  }
  async listProfiles() {
    return this.list.map((p) => ({ ...p }));
  }
  async arm(id) {
    this.calls.push(['arm', id]);
    return undefined;
  }
  async disarm(id) {
    this.calls.push(['disarm', id]);
    return undefined;
  }
  start() {}
  stop() {}
}

async function profileSwitches() {
  const backend = new Backend([
    { id: 'a', title: 'Away', state: 'disarmed' },
    { id: 'g', title: 'Garage only', state: 'armed' },
  ]);
  const platform = fakePlatform();
  platform.config = { host: '192.0.2.1' };
  const controller = new AlarmController(backend, { mapping: {}, unmappedMode: 'away', triggerOnEntryDelay: false, log: platform.log });
  await controller.refresh();
  controller.stop();
  const acc = new FakeAccessory('Arm profiles', 'uuid:p');
  new ProfileSwitchesAccessory(platform, acc, controller);
  return { backend, controller, acc, platform };
}

test('profile switches: one switch per profile, on while armed', async () => {
  const { acc } = await profileSwitches();
  assert.deepEqual(acc.serviceKeys(), ['Switch/profile-a', 'Switch/profile-g']);
  assert.equal(acc.getServiceById(S.Switch, 'profile-a').get(C.On), false);
  assert.equal(acc.getServiceById(S.Switch, 'profile-g').get(C.On), true);
  assert.equal(acc.getServiceById(S.Switch, 'profile-g').get(C.ConfiguredName), 'Garage only');
});

test('profile switches arm only their own profile; disarming is refused by default', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { backend, acc } = await profileSwitches();
  await acc.getServiceById(S.Switch, 'profile-a').getCharacteristic(C.On).setHandler(true);
  assert.deepEqual(backend.calls, [['arm', 'a']]); // "Garage only" stays armed
  assert.equal(acc.getServiceById(S.Switch, 'profile-a').get(C.On), true);
  const g = acc.getServiceById(S.Switch, 'profile-g');
  g.setCharacteristic(C.On, false); // what Home shows while the request runs
  await assert.rejects(g.getCharacteristic(C.On).setHandler(false), HapStatusError);
  assert.deepEqual(backend.calls, [['arm', 'a']]);
  t.mock.timers.tick(100);
  assert.equal(g.get(C.On), true); // snapped back
});

test('profileSwitchesDisarm: a profile switch can disarm', async () => {
  const { backend, acc, platform } = await profileSwitches();
  platform.config.profileSwitchesDisarm = true;
  await acc.getServiceById(S.Switch, 'profile-g').getCharacteristic(C.On).setHandler(false);
  assert.deepEqual(backend.calls, [['disarm', 'g']]);
  assert.equal(acc.getServiceById(S.Switch, 'profile-g').get(C.On), false);
});

test('profile titles become HomeKit-safe names', () => {
  assert.equal(safeName('Garage only', 'x'), 'Garage only');
  assert.equal(safeName('  «Nuit» 🌙 ', 'x'), 'Nuit');
  assert.equal(safeName('\u202eEvil\n', 'x'), 'Evil');
  assert.equal(safeName('💥', 'Arm profile'), 'Arm profile');
  assert.equal(safeName('a'.repeat(100), 'x').length, 64);
});

test('profile switches follow profiles added and removed in Protect', async () => {
  const { backend, controller, acc } = await profileSwitches();
  backend.emit('partial', { id: 'n', title: 'Night', state: 'disarmed' });
  assert.deepEqual(acc.serviceKeys(), ['Switch/profile-a', 'Switch/profile-g', 'Switch/profile-n']);
  backend.emit('removed', 'g');
  assert.deepEqual(acc.serviceKeys(), ['Switch/profile-a', 'Switch/profile-n']);
  backend.emit('partial', { id: 'n', state: 'armed' });
  assert.equal(acc.getServiceById(S.Switch, 'profile-n').get(C.On), true);
  controller.stop();
});

test('enabled extras are created; disabled ones are not', () => {
  const { platform } = makePlatform({ panicSwitch: true, sirenTestSwitch: true });
  platform.controller = Object.assign(new EventEmitter(), { allProfiles: [] });
  platform.setupExtras();
  assert.ok(platform.extras.panic instanceof PanicAccessory);
  assert.ok(platform.extras.sirenTest instanceof SirenTestAccessory);
  assert.equal(platform.extras.profiles, undefined);
});

/* Device health ------------------------------------------------------------ */

test('offline sensor shows a fault (deviceHealth), not when disabled', () => {
  for (const [deviceHealth, expected] of [[true, C.StatusFault.GENERAL_FAULT], [false, C.StatusFault.NO_FAULT]]) {
    const platform = fakePlatform({ deviceHealth });
    const acc = new FakeAccessory('Door', 'uuid:d');
    const h = new SensorAccessory(platform, acc, P.entrySensor());
    assert.equal(acc.getService(S.ContactSensor).get(C.StatusFault), C.StatusFault.NO_FAULT);
    h.update({ state: 'DISCONNECTED' });
    assert.equal(acc.getService(S.ContactSensor).get(C.StatusFault), expected);
  }
});

test('health changes are logged once each: offline, low battery, tampering', () => {
  const { platform, logs } = makePlatform();
  platform.addDevice(P.entrySensor());
  platform.updateHealth();
  const warns = () => logs.filter(([l]) => l === 'warn').map(([, m]) => m);
  assert.deepEqual(warns(), []);
  const upd = (patch) => platform.onDeviceMessage({ type: 'update', item: { id: 'sensor1', modelKey: 'sensor', ...patch } });
  upd({ state: 'DISCONNECTED' });
  upd({ batteryStatus: { isLow: true } });
  upd({ batteryStatus: { isLow: true } });
  upd({ tamperingDetectedAt: 5 });
  assert.deepEqual(warns(), ['Front door: offline', 'Front door: low battery', 'Front door: tampering detected']);
  upd({ state: 'CONNECTED' });
  assert.ok(logs.some(([l, m]) => l === 'info' && m === 'Front door: back online'));
});

test('offlineDeviceFault: an offline device shows a fault on the security system', () => {
  const { platform } = makePlatform({ offlineDeviceFault: true });
  const controller = Object.assign(new EventEmitter(), { validTargets: [1, 3], state: { known: true, current: 3, target: 3, fault: false } });
  platform.security = new SecuritySystemAccessory(platform, new FakeAccessory('Alarm', 'uuid:alarm'), controller);
  const svc = platform.security.service;
  platform.addDevice(P.entrySensor());
  platform.updateHealth();
  assert.equal(svc.get(C.StatusFault), C.StatusFault.NO_FAULT);
  platform.onDeviceMessage({ type: 'update', item: { id: 'sensor1', modelKey: 'sensor', state: 'DISCONNECTED' } });
  assert.equal(svc.get(C.StatusFault), C.StatusFault.GENERAL_FAULT);
  platform.onDeviceMessage({ type: 'update', item: { id: 'sensor1', modelKey: 'sensor', state: 'CONNECTED' } });
  assert.equal(svc.get(C.StatusFault), C.StatusFault.NO_FAULT);
});

test('without offlineDeviceFault, an offline device leaves the security system alone', () => {
  const { platform } = makePlatform();
  let fault;
  platform.security = { setTampered() {}, setDeviceFault: (v) => (fault = v) };
  platform.addDevice(P.entrySensor({ state: 'DISCONNECTED' }));
  platform.updateHealth();
  assert.equal(fault, false);
});

/* Client endpoints ---------------------------------------------------------- */

test('client: siren test sound and webhook endpoints', async () => {
  const { ProtectClient } = require('../lib/protect/client');
  const c = new ProtectClient({ host: 'x', apiKey: 'k', verifySsl: false, log: quietLog() });
  const calls = [];
  c.call = async (...args) => calls.push(args);
  await c.testSiren('a b');
  await c.alarmWebhook('id/1');
  assert.deepEqual(calls, [
    ['POST', '/v1/sirens/a%20b/test-sound', {}],
    ['POST', '/v1/alarm-manager/webhook/id%2F1'],
  ]);
});

test('client: the webhook trigger ID never appears in an error message', async () => {
  const { ProtectClient } = require('../lib/protect/client');
  const c = new ProtectClient({ host: 'x', apiKey: 'k', verifySsl: false, log: quietLog() });
  c.call = async (method, path) => {
    throw new Error(`${method} ${path}: HTTP 404`);
  };
  await assert.rejects(c.alarmWebhook('s3cr3t-id'), (err) => !err.message.includes('s3cr3t') && err.message.includes('<webhook id>'));
});

test('health log lines strip control characters from device names', () => {
  const { platform, logs } = makePlatform();
  platform.addDevice(P.entrySensor({ name: 'Door\n[fake] API key: x', state: 'DISCONNECTED' }));
  platform.updateHealth();
  assert.ok(logs.some(([l, m]) => l === 'warn' && m === 'Door [fake] API key: x: offline'));
});

