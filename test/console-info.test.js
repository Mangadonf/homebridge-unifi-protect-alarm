'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { UniFiProtectAlarmPlatform } = require('../lib/platform');
const { SecuritySystemAccessory } = require('../lib/accessories/security-system');
const { serialFromMac, firmware } = require('../lib/accessories/devices');
const { hap, Service: S, Characteristic: C, FakeAccessory, quietLog } = require('./helpers/fake-hap');

function makePlatform(client, config = {}) {
  const logs = [];
  const api = { hap, on() {}, platformAccessory: FakeAccessory, registerPlatformAccessories() {}, updatePlatformAccessories() {}, unregisterPlatformAccessories() {} };
  const platform = new UniFiProtectAlarmPlatform(quietLog(logs), { host: '192.0.2.1', apiKey: 'k', ...config }, api);
  platform.client = client;
  return { platform, logs };
}

function makeSecurity(platform) {
  const controller = Object.assign(new EventEmitter(), { validTargets: [1, 3], state: { known: true, current: 3, target: 3 } });
  const acc = new FakeAccessory('Alarm', 'uuid:alarm');
  const security = new SecuritySystemAccessory(platform, acc, controller);
  return { security, info: acc.getService(S.AccessoryInformation) };
}

test('serialFromMac and firmware', () => {
  assert.equal(serialFromMac('70:a7:41:12:34:56'), '70A741123456');
  assert.equal(serialFromMac('70A741123456'), '70A741123456');
  assert.equal(serialFromMac('70-a7-41-12-34-56'), '70A741123456');
  assert.equal(serialFromMac(undefined), undefined);
  assert.equal(serialFromMac('not a mac'), undefined);
  assert.equal(firmware('7.4.0-beta.2'), '7.4.0');
  assert.equal(firmware('6.1.79'), '6.1.79');
});

test('security system shows the NVR MAC as serial number and the Protect version as firmware', async () => {
  const client = { metaInfo: async () => ({ applicationVersion: '7.4.1' }), nvrInfo: async () => ({ id: 'n', mac: '70:a7:41:12:34:56' }) };
  const { platform, logs } = makePlatform(client);
  await platform.readConsoleInfo(true);
  const { info } = makeSecurity(platform);
  assert.equal(info.get(C.SerialNumber), '70A741123456');
  assert.equal(info.get(C.FirmwareRevision), '7.4.1');
  assert.ok(logs.some((l) => /UniFi Protect 7\.4\.1/.test(l)));
});

test('falls back to the host when /v1/nvrs fails, and keeps the version', async () => {
  const client = { metaInfo: async () => ({ applicationVersion: '7.4.1' }), nvrInfo: async () => { throw new Error('HTTP 404'); } };
  const { platform } = makePlatform(client);
  await platform.readConsoleInfo(true);
  const { info } = makeSecurity(platform);
  assert.equal(info.get(C.SerialNumber), '192.0.2.1');
  assert.equal(info.get(C.FirmwareRevision), '7.4.1');
});

test('nothing known: serial is the host, firmware left alone', async () => {
  const client = { metaInfo: async () => { throw new Error('down'); }, nvrInfo: async () => { throw new Error('down'); } };
  const { platform, logs } = makePlatform(client);
  await platform.readConsoleInfo(true);
  const { info } = makeSecurity(platform);
  assert.equal(info.get(C.SerialNumber), '192.0.2.1');
  assert.equal(info.get(C.FirmwareRevision), undefined);
  assert.ok(logs.some((l) => /Cannot reach the Protect integration API/.test(l)));
});

test('a later refresh picks up a Protect update and keeps known values on failure', async () => {
  let version = '7.4.1';
  let fail = false;
  const client = {
    metaInfo: async () => { if (fail) throw new Error('x'); return { applicationVersion: version }; },
    nvrInfo: async () => { if (fail) throw new Error('x'); return { mac: '70a741123456' }; },
  };
  const { platform } = makePlatform(client);
  await platform.readConsoleInfo(true);
  const { security, info } = makeSecurity(platform);
  version = '7.5.0';
  await platform.readConsoleInfo(false);
  security.setConsoleInfo(platform.consoleInfo);
  assert.equal(info.get(C.FirmwareRevision), '7.5.0');
  fail = true;
  await platform.readConsoleInfo(false);
  security.setConsoleInfo(platform.consoleInfo);
  assert.equal(info.get(C.SerialNumber), '70A741123456');
  assert.equal(info.get(C.FirmwareRevision), '7.5.0');
});

test('nvrInfo accepts an object or a list', async () => {
  const { ProtectClient } = require('../lib/protect/client');
  const c = new ProtectClient({ host: 'x', apiKey: 'k', verifySsl: false, log: quietLog([]) });
  c.call = async () => ({ mac: 'a' });
  assert.deepEqual(await c.nvrInfo(), { mac: 'a' });
  c.call = async () => [{ mac: 'b' }];
  assert.deepEqual(await c.nvrInfo(), { mac: 'b' });
  c.call = async () => [];
  assert.deepEqual(await c.nvrInfo(), {});
});
