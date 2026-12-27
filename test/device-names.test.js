'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SensorAccessory, RelayAccessory, AlarmHubAccessory } = require('../lib/accessories/devices');
const { Service: S, Characteristic: C, FakeAccessory, fakePlatform } = require('./helpers/fake-hap');
const P = require('./helpers/payloads');

function make(Cls, device, acc = new FakeAccessory(device.name, `uuid:${device.id}`)) {
  const platform = fakePlatform();
  const saved = [];
  platform.api.updatePlatformAccessories = (list) => saved.push(...list);
  return { platform, acc, saved, h: new Cls(platform, acc, device) };
}
const names = (svc) => [svc.displayName, svc.get(C.Name), svc.get(C.ConfiguredName)];
const all = (name) => [name, name, name];

test('a sensor renamed in Protect is renamed with its services, and saved', () => {
  const { acc, h, saved } = make(SensorAccessory, P.entrySensor({ name: 'USL-Entry' }));
  saved.length = 0; // the firmware version, saved at creation
  h.update({ isOpened: true });
  assert.equal(saved.length, 0);
  h.update({ name: 'Front door' });
  assert.equal(acc.displayName, 'Front door');
  assert.equal(acc.getService(S.AccessoryInformation).get(C.Name), 'Front door');
  assert.deepEqual(names(acc.getService(S.ContactSensor)), all('Front door'));
  assert.deepEqual(names(acc.getService(S.Battery)), all('Front door batterie'));
  assert.ok(saved.length > 0);
  saved.length = 0;
  h.update({ name: 'Front door' });
  assert.equal(saved.length, 0);
});

test('a rename made while Homebridge was stopped is picked up at startup', () => {
  const { acc } = make(SensorAccessory, P.entrySensor({ name: 'USL-Entry' }));
  make(SensorAccessory, P.entrySensor({ name: 'Front door' }), acc);
  assert.equal(acc.displayName, 'Front door');
  assert.deepEqual(names(acc.getService(S.ContactSensor)), all('Front door'));
});

test('a name chosen in Apple Home is kept', () => {
  const { acc, h } = make(SensorAccessory, P.entrySensor({ name: 'USL-Entry' }));
  const contact = acc.getService(S.ContactSensor);
  contact.setCharacteristic(C.ConfiguredName, 'My door');
  h.update({ name: 'Front door' });
  h.update({ name: 'Back door' });
  assert.equal(contact.get(C.ConfiguredName), 'My door');
  assert.equal(acc.getService(S.Battery).get(C.ConfiguredName), 'Back door batterie');
});

test('an update without a name, or with an empty one, changes nothing', () => {
  const { acc, h } = make(SensorAccessory, P.entrySensor({ name: 'Front door' }));
  h.update({ name: '' });
  h.update({ name: null });
  assert.equal(acc.displayName, 'Front door');
  assert.deepEqual(names(acc.getService(S.ContactSensor)).slice(0, 1), ['Front door']);
});

test('a name over 64 characters, cut by HAP-NodeJS, still follows a rename', () => {
  const long = `${'a'.repeat(63)}😀 door`;
  const { acc, h } = make(SensorAccessory, P.entrySensor({ name: long }));
  const contact = acc.getService(S.ContactSensor);
  contact.setCharacteristic(C.ConfiguredName, 'a'.repeat(63));
  h.update({ name: 'Front door' });
  assert.equal(contact.get(C.ConfiguredName), 'Front door');
});

test('relay outputs and inputs follow their own name; a partial update keeps the last known one', () => {
  const device = { id: 'r', modelKey: 'relay', name: 'Relay', outputs: [{ id: 1, name: 'Gate', state: 'off' }, { id: 2, state: 'off' }], inputs: [{ id: 1, name: 'Bell', state: 'off' }] };
  const { acc, h } = make(RelayAccessory, device);
  const shown = (type, sub) => acc.getServiceById(type, sub).get(C.ConfiguredName);
  h.update({ outputs: [{ id: 1, state: 'on' }, { id: 2, state: 'off' }] });
  assert.equal(shown(S.Switch, 'out-1'), 'Gate');
  h.update({ name: 'Garage', outputs: [{ id: 1, name: 'Garage gate' }, { id: 2 }], inputs: [{ id: 1, name: 'Doorbell' }] });
  assert.equal(shown(S.Switch, 'out-1'), 'Garage gate');
  assert.equal(shown(S.Switch, 'out-2'), 'Garage sortie 2');
  assert.equal(shown(S.ContactSensor, 'in-1'), 'Doorbell');
});

test('an Alarm Hub zone follows its own name', () => {
  const device = { id: 'h', modelKey: 'linkstation', name: 'Hub', isAlarmHub: true, alarmHub: { input: { 1: { name: 'Zone A', inputType: 'CONTACT' } } } };
  const { acc, h } = make(AlarmHubAccessory, device);
  h.update({ alarmHub: { input: { 1: { name: 'Kitchen' } } } });
  assert.deepEqual(names(acc.getServiceById(S.ContactSensor, 'zone-1')), all('Kitchen'));
});
