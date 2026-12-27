'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { UniFiProtectAlarmPlatform } = require('../lib/platform');
const { hap, Service: S, Characteristic: C, FakeAccessory, quietLog } = require('./helpers/fake-hap');
const { sensor } = require('./helpers/payloads');

const { firmwareVersion: _none, ...entry } = sensor(); // the official API sends no firmwareVersion

async function sync(device, consoleInfo) {
  const api = { hap, on() {}, platformAccessory: FakeAccessory, registerPlatformAccessories() {}, updatePlatformAccessories() {}, unregisterPlatformAccessories() {} };
  const platform = new UniFiProtectAlarmPlatform(quietLog([]), { host: '192.0.2.1', apiKey: 'k' }, api);
  platform.consoleInfo = consoleInfo;
  platform.client = { listDevices: async () => [device] };
  await platform.syncDevices();
  const info = platform.handlers.get(device.id).accessory.getService(S.AccessoryInformation);
  return { platform, shown: () => info.get(C.FirmwareRevision) };
}

test('a device shows the Protect version as firmware, and follows a Protect update', async () => {
  const { platform, shown } = await sync(entry, { version: '7.4.119' });
  assert.equal(shown(), '7.4.119');
  platform.consoleInfo = { version: '7.5.0' };
  await platform.syncDevices();
  assert.equal(shown(), '7.5.0');
});

test('a firmware version reported by the device itself wins', async () => {
  const { shown } = await sync({ ...entry, firmwareVersion: '1.4.2' }, { version: '7.4.119' });
  assert.equal(shown(), '1.4.2');
});

test('no version known: firmware left alone', async () => {
  const { shown } = await sync(entry, undefined);
  assert.equal(shown(), undefined);
});

test('a cached accessory shows its last known version at once after a restart', async () => {
  const { platform } = await sync(entry, { version: '7.4.119' });
  const accessory = platform.handlers.get(entry.id).accessory;
  const char = accessory.getService(S.AccessoryInformation).getCharacteristic(C.FirmwareRevision);
  char.value = '0'; // what Homebridge does before it hands over a cached accessory
  char.props = undefined;
  platform.configureAccessory(accessory);
  assert.equal(char.value, '7.4.119');
  assert.match(char.props.description, /7\.4\.119/); // raises the bridge configuration number when the version changes
});

test('the cache is saved only when the version changes', async () => {
  const { platform } = await sync(entry, { version: '7.4.119' });
  const saved = [];
  platform.api.updatePlatformAccessories = (list) => saved.push(...list);
  await platform.syncDevices();
  assert.equal(saved.length, 0);
  platform.consoleInfo = { version: '7.5.0' };
  await platform.syncDevices();
  assert.equal(saved.length, 1);
});
