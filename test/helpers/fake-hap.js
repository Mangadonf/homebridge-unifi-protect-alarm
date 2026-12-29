'use strict';
// Minimal stand-in for HAP-NodeJS: just what the accessories use, so the tests need no extra dependency.

const CONSTANTS = {
  StatusTampered: { NOT_TAMPERED: 0, TAMPERED: 1 },
  StatusLowBattery: { BATTERY_LEVEL_NORMAL: 0, BATTERY_LEVEL_LOW: 1 },
  StatusFault: { NO_FAULT: 0, GENERAL_FAULT: 1 },
  ContactSensorState: { CONTACT_DETECTED: 0, CONTACT_NOT_DETECTED: 1 },
  LeakDetected: { LEAK_NOT_DETECTED: 0, LEAK_DETECTED: 1 },
  SmokeDetected: { SMOKE_NOT_DETECTED: 0, SMOKE_DETECTED: 1 },
  CarbonMonoxideDetected: { CO_LEVELS_NORMAL: 0, CO_LEVELS_ABNORMAL: 1 },
  ProgrammableSwitchEvent: { SINGLE_PRESS: 0, DOUBLE_PRESS: 1, LONG_PRESS: 2 },
  ServiceLabelNamespace: { DOTS: 0, ARABIC_NUMERALS: 1 },
  ChargingState: { NOT_CHARGING: 0, CHARGING: 1, NOT_CHARGEABLE: 2 },
};

const typeCache = new Map();
function typeFor(name, base) {
  if (!typeCache.has(name)) {
    typeCache.set(name, base(name));
  }
  return typeCache.get(name);
}

/** Characteristic.X is { UUID: 'X', ...constants }. */
const Characteristic = new Proxy({}, { get: (_t, name) => typeFor(`C:${String(name)}`, () => ({ UUID: String(name), ...(CONSTANTS[name] ?? {}) })) });

class FakeCharacteristic {
  constructor(type) {
    this.type = type;
    this.value = undefined;
    this.setHandler = undefined;
  }
  onSet(fn) {
    this.setHandler = fn;
    return this;
  }
  onGet(fn) {
    this.getHandler = fn;
    return this;
  }
  updateValue(value) {
    this.value = value;
    return this;
  }
  sendEventNotification(value) {
    this.notified = value;
    return this.updateValue(value);
  }
  setProps(props) {
    this.props = props;
    return this;
  }
}

class FakeService {
  constructor(displayName, subtype) {
    this.displayName = displayName;
    this.subtype = subtype;
    this.UUID = this.constructor.UUID;
    this.chars = new Map();
    this.optional = new Set();
  }
  getCharacteristic(type) {
    if (!this.chars.has(type.UUID)) {
      this.chars.set(type.UUID, new FakeCharacteristic(type));
    }
    return this.chars.get(type.UUID);
  }
  testCharacteristic(type) {
    return this.optional.has(type.UUID);
  }
  addOptionalCharacteristic(type) {
    this.optional.add(type.UUID);
  }
  addCharacteristic(type) {
    this.optional.add(type.UUID);
    return this.getCharacteristic(type);
  }
  setCharacteristic(type, value) {
    this.getCharacteristic(type).value = value;
    return this;
  }
  updateCharacteristic(type, value) {
    return this.setCharacteristic(type, value);
  }
  addLinkedService(svc) {
    (this.linked ??= []).push(svc);
  }
  /** Test helper: current value of a characteristic. */
  get(type) {
    return this.chars.get(type.UUID)?.value;
  }
}

/** Service.X is a FakeService subclass whose UUID is 'X'. */
const Service = new Proxy(
  {},
  {
    get: (_t, name) =>
      typeFor(`S:${String(name)}`, () => {
        const cls = class extends FakeService {};
        cls.UUID = String(name);
        return cls;
      }),
  },
);

class FakeAccessory {
  constructor(displayName, UUID) {
    this.displayName = displayName;
    this.UUID = UUID;
    this.context = {};
    this.services = [new Service.AccessoryInformation(displayName)];
  }
  getService(type) {
    return this.services.find((s) => s.UUID === type.UUID);
  }
  getServiceById(type, subtype) {
    return this.services.find((s) => s.UUID === type.UUID && s.subtype === subtype);
  }
  addService(type, name, subtype) {
    const svc = new type(name, subtype);
    this.services.push(svc);
    return svc;
  }
  removeService(svc) {
    this.services = this.services.filter((s) => s !== svc);
  }
  /** Test helper: "UUID/subtype" of every service but AccessoryInformation. */
  serviceKeys() {
    return this.services.filter((s) => s.UUID !== 'AccessoryInformation').map((s) => `${s.UUID}/${s.subtype ?? ''}`).sort();
  }
}

class HapStatusError extends Error {
  constructor(status) {
    super(`HAP status ${status}`);
    this.hapStatus = status;
  }
}

const hap = { Service, Characteristic, HapStatusError, HAPStatus: {}, uuid: { generate: (s) => `uuid:${s}` } };

function quietLog(sink = []) {
  const push = (level) => (m) => sink.push([level, m]);
  return { debug: push('debug'), info: push('info'), warn: push('warn'), error: push('error') };
}

/** A platform-like object for accessories tested on their own. */
function fakePlatform(cfg = {}, client = {}) {
  const { DEFAULTS } = require('../../lib/settings');
  const logs = [];
  return { api: { hap, updatePlatformAccessories() {} }, cfg: { ...DEFAULTS, ...cfg }, client, log: quietLog(logs), logs };
}

module.exports = { hap, Service, Characteristic, FakeAccessory, HapStatusError, fakePlatform, quietLog };
