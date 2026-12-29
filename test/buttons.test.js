'use strict';
// Action Button (USL-Button) and key fobs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { UniFiProtectAlarmPlatform } = require('../lib/platform');
const { hap, Service: S, Characteristic: C, FakeAccessory, quietLog } = require('./helpers/fake-hap');
const P = require('./helpers/payloads');

function setup(device) {
  const logs = [];
  const api = { hap, on() {}, updatePlatformAccessories() {}, platformAccessory: FakeAccessory, registerPlatformAccessories() {}, unregisterPlatformAccessories() {} };
  const platform = new UniFiProtectAlarmPlatform(quietLog(logs), { host: '192.0.2.1', apiKey: 'k' }, api);
  platform.addDevice(device);
  const handler = platform.handlers.get(device.id);
  const presses = [];
  for (const svc of handler.accessory.services.filter((s) => s.UUID === 'StatelessProgrammableSwitch')) {
    svc.getCharacteristic(C.ProgrammableSwitchEvent).sendEventNotification = (v) => presses.push([svc.subtype, v]);
  }
  const press = (id, button, extra = {}, type = 'add') =>
    platform.onEventMessage({
      type,
      item: { modelKey: 'event', id, type: 'sensorButtonPressed', device: device.id, start: 1, metadata: { button: { text: button }, ...extra } },
    });
  return { platform, handler, acc: handler.accessory, presses, press, logs };
}

test('Action Button: one programmable switch named after the device, and a battery', () => {
  const { acc } = setup(P.actionButton());
  assert.deepEqual(acc.serviceKeys(), ['Battery/', 'StatelessProgrammableSwitch/button-main']);
  assert.equal(acc.getServiceById(S.StatelessProgrammableSwitch, 'button-main').displayName, 'Bedside button');
  assert.equal(acc.getService(S.Battery).get(C.BatteryLevel), 100);
});

test('each press fires once, even when the event ends in a second frame', () => {
  const { platform, presses, press } = setup(P.actionButton());
  press('e1', 'main');
  platform.onEventMessage({ type: 'update', item: { modelKey: 'event', id: 'e1', end: 2 } });
  assert.deepEqual(presses, [['button-main', 0]]);
  press('e2', 'main');
  assert.equal(presses.length, 2, 'the same press again is a new event');
});

test('press types: single, double and long; single when the API does not say', () => {
  const { presses, press } = setup(P.actionButton());
  press('e1', 'main', { buttonPressType: { text: 'press' } });
  press('e2', 'main', { buttonPressType: { text: 'doublePress' } });
  press('e3', 'main', { buttonPressType: { text: 'longPress' } });
  press('e4', 'main');
  assert.deepEqual(presses.map(([, v]) => v), [0, 1, 2, 0]);
  press('e5', 'main', { buttonPressType: { text: 'constructor' } });
  assert.equal(presses.length, 4, 'unknown press type ignored');
});

test('a single button fires whatever name the console gives it, or without a button list', () => {
  for (const device of [P.actionButton(), P.actionButton({ featureFlags: undefined }), P.actionButton({ featureFlags: { buttons: [] } })]) {
    const { presses, press } = setup(device);
    press('e1', 'function');
    assert.deepEqual(presses, [['button-main', 0]]);
  }
});

test('key fob: numbered buttons, only the pressed one fires', () => {
  const { acc, presses, press, logs } = setup(P.keyFob());
  const switches = acc.services.filter((s) => s.UUID === 'StatelessProgrammableSwitch');
  assert.deepEqual(switches.map((s) => [s.displayName, s.get(C.ServiceLabelIndex)]), [['Arm', 1], ['Night', 2], ['Disarm', 3], ['Panic', 4], ['Right', 5], ['Left', 6]]);
  assert.equal(acc.getService(S.ServiceLabel).linked.length, 6);
  press('e1', 'disarm');
  assert.deepEqual(presses, [['button-disarm', 0]]);
  press('e2', 'other');
  assert.equal(presses.length, 1);
  assert.ok(logs.some(([l, m]) => l === 'debug' && /unknown button/.test(m)));
});

test('a sleeping button is not offline; a low battery is still reported', () => {
  const { handler } = setup(P.actionButton());
  assert.deepEqual(handler.health(), { online: true, lowBattery: false, tampered: false });
  handler.update({ awayState: 'DEVICE_LOST', wirelessConnectionState: { batteryStatus: { percentage: 5, isLow: true } } });
  assert.deepEqual(handler.health(), { online: true, lowBattery: true, tampered: false });
});

test('a rename in Protect reaches the button', () => {
  const { handler, acc } = setup(P.actionButton());
  handler.update({ name: 'Hall button' });
  assert.equal(acc.displayName, 'Hall button');
  assert.equal(acc.getServiceById(S.StatelessProgrammableSwitch, 'button-main').displayName, 'Hall button');
});
