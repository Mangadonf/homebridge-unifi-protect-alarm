'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { UniFiProtectAlarmPlatform } = require('../lib/platform');
const { SensorAccessory } = require('../lib/accessories/devices');
const { hap, Service: S, Characteristic: C, FakeAccessory, quietLog } = require('./helpers/fake-hap');
const P = require('./helpers/payloads');

function makePlatform(config = {}) {
  const logs = [];
  const registered = [];
  const api = {
    hap,
    updatePlatformAccessories() {},
    on() {},
    platformAccessory: FakeAccessory,
    registerPlatformAccessories: (_p, _n, accs) => registered.push(...accs),
    unregisterPlatformAccessories() {},
  };
  const platform = new UniFiProtectAlarmPlatform(quietLog(logs), { host: '192.0.2.1', apiKey: 'k', ...config }, api);
  return { platform, logs, registered };
}

const ev = (type, item) => ({ type, item: { modelKey: 'event', ...item } });

test('smoke alarm "end" arrives as a partial update and still clears the alarm', () => {
  const { platform } = makePlatform();
  platform.addDevice(P.smokeSensor());
  const smoke = platform.handlers.get('smoke1').accessory.getService(S.SmokeSensor);
  platform.onEventMessage(ev('add', { id: 'e1', type: 'sensorAlarm', device: 'smoke1', start: 1, end: null, metadata: { alarmType: { text: 'smoke' } } }));
  assert.equal(smoke.get(C.SmokeDetected), C.SmokeDetected.SMOKE_DETECTED);
  assert.equal(platform.events.size, 1);
  // Real update frames only carry what changed.
  platform.onEventMessage(ev('update', { id: 'e1', end: 2 }));
  assert.equal(smoke.get(C.SmokeDetected), C.SmokeDetected.SMOKE_NOT_DETECTED);
  assert.equal(platform.events.size, 0);
});

test('updates for unknown events and other model keys are ignored', () => {
  const { platform } = makePlatform();
  platform.addDevice(P.smokeSensor());
  platform.onEventMessage(ev('update', { id: 'old', end: 2 }));
  platform.onEventMessage({ type: 'add', item: { modelKey: 'camera', id: 'c1', type: 'sensorAlarm', device: 'smoke1' } });
  platform.onEventMessage(ev('remove', { id: 'x' }));
  assert.equal(platform.handlers.get('smoke1').smoke, false);
  assert.equal(platform.events.size, 0);
});

test('an open smoke alarm is not dropped from the open events: its end still clears it', () => {
  const { platform } = makePlatform();
  platform.addDevice(P.smokeSensor());
  platform.onEventMessage(ev('add', { id: 's', type: 'sensorAlarm', device: 'smoke1', start: 1, metadata: { alarmType: { text: 'smoke' } } }));
  for (let i = 0; i < 600; i++) platform.onEventMessage(ev('add', { id: `m${i}`, type: 'sensorMotion', device: 'none', start: i }));
  assert.equal(platform.events.size, 500);
  platform.onEventMessage(ev('update', { id: 's', end: 2 }));
  assert.equal(platform.handlers.get('smoke1').smoke, false);
  // A removed event is over too.
  platform.onEventMessage(ev('add', { id: 'r', type: 'sensorAlarm', device: 'smoke1', start: 1, metadata: { alarmType: { text: 'smoke' } } }));
  assert.equal(platform.handlers.get('smoke1').smoke, true);
  platform.onEventMessage(ev('remove', { id: 'r' }));
  assert.equal(platform.handlers.get('smoke1').smoke, false);
});

test('open events are capped', () => {
  const { platform } = makePlatform();
  for (let i = 0; i < 600; i++) {
    platform.onEventMessage(ev('add', { id: `e${i}`, type: 'sensorMotion', device: 'none', start: i }));
  }
  assert.equal(platform.events.size, 500);
  assert.ok(!platform.events.has('e0'));
  assert.ok(platform.events.has('e599'));
});

test('device websocket updates reach the accessory; tamper reaches the security system', () => {
  const { platform } = makePlatform();
  platform.addDevice(P.entrySensor());
  let tampered;
  platform.security = { setTampered: (v) => (tampered = v) };
  platform.onDeviceMessage({ type: 'update', item: { id: 'sensor1', modelKey: 'sensor', isOpened: true } });
  const contact = platform.handlers.get('sensor1').accessory.getService(S.ContactSensor);
  assert.equal(contact.get(C.ContactSensorState), C.ContactSensorState.CONTACT_NOT_DETECTED);
  assert.equal(tampered, false);
  platform.onDeviceMessage({ type: 'update', item: { id: 'sensor1', modelKey: 'sensor', tamperingDetectedAt: 5 } });
  assert.equal(tampered, true);
});

test('which devices are exposed', () => {
  const { platform } = makePlatform({ excludeDevices: ['Hallway'], exposeRelays: false });
  assert.equal(platform.wants(P.entrySensor()), true);
  assert.equal(platform.wants(P.motionSensor()), false); // excluded by name
  assert.equal(platform.wants(P.siren()), true);
  assert.equal(platform.wants(P.relay()), false);
  assert.equal(platform.wants(P.alarmHub()), true);
  assert.equal(platform.wants(P.alarmHub({ isAlarmHub: false })), false); // plain link station
  assert.equal(platform.wants({ id: 'f', modelKey: 'fob' }), false);
});

test('debug logs the raw payload of each new device', () => {
  const { platform, logs } = makePlatform({ debug: true });
  platform.addDevice(P.siren());
  assert.ok(logs.some(([l, m]) => l === 'info' && m.startsWith('[device] siren siren1 {')));
  assert.ok(platform.handlers.get('siren1'));
});

test('an unsupported siren duration is reported at startup', () => {
  const { logs } = makePlatform({ sirenDuration: 15 });
  assert.ok(logs.some(([l, m]) => l === 'warn' && m.includes('using 20 s')));
});

test('handlers are sensor accessories for sensors', () => {
  const { platform } = makePlatform();
  platform.addDevice(P.environmentalSensor());
  assert.ok(platform.handlers.get('env1') instanceof SensorAccessory);
});

test('numeric and list settings are checked at runtime, not only by the UI form', () => {
  const { platform, logs } = makePlatform({ refreshInterval: 0, momentaryResetSeconds: 'x', excludeDevices: 'siren1' });
  assert.equal(platform.config.refreshInterval, 300);
  assert.equal(platform.config.momentaryResetSeconds, 30);
  assert.deepEqual(platform.config.excludeDevices, []);
  for (const key of ['refreshInterval', 'momentaryResetSeconds', 'excludeDevices']) {
    assert.ok(logs.some(([l, m]) => l === 'warn' && m.includes(key)), key);
  }
  const ok = makePlatform({ refreshInterval: '120', momentaryResetSeconds: 10 });
  assert.equal(ok.platform.config.refreshInterval, 120);
  assert.equal(ok.platform.config.momentaryResetSeconds, 10);
  assert.ok(!ok.logs.some(([l]) => l === 'warn'));
});
