'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { UniFiProtectAlarmPlatform } = require('../lib/platform');
const { hap, Service: S, Characteristic: C, FakeAccessory, quietLog } = require('./helpers/fake-hap');
const { sensor } = require('./helpers/payloads');

const { firmwareVersion: _none, ...entry } = sensor(); // the official API sends no firmwareVersion

async function sync(device, consoleInfo) {
  const api = { hap, on() {}, platformAccessory: FakeAccessory, registerPlatformAccessories() {}, unregisterPlatformAccessories() {} };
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
