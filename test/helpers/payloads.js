'use strict';
// Device payloads shaped like the official Protect integration API (GET /v1/sensors, /v1/sirens,
// /v1/relays, /v1/alarm-hubs). They follow the published OpenAPI schema; they were NOT captured
// from real SuperLink hardware. Replace them with real captures (debug: true) when available.

const wireless = (pct = 90, isLow = false) => ({ signalState: { signalQuality: 80, signalStrength: -60 }, batteryStatus: { percentage: pct, isLow }, bridge: 'bridge1' });
const off = { isEnabled: false };

function sensor(overrides = {}) {
  return {
    id: 'sensor1',
    modelKey: 'sensor',
    state: 'CONNECTED',
    name: 'Front door',
    mac: 'AABBCCDDEEFF',
    type: 'UP-SENSE',
    firmwareVersion: '1.2.3',
    mountType: 'door',
    batteryStatus: { percentage: 95, isLow: false },
    stats: { light: { value: null, status: 'unknown' }, humidity: { value: null, status: 'unknown' }, temperature: { value: null, status: 'unknown' } },
    lightSettings: { ...off },
    humiditySettings: { ...off },
    temperatureSettings: { ...off },
    isOpened: false,
    openStatusChangedAt: null,
    isMotionDetected: false,
    motionDetectedAt: null,
    motionSettings: { isEnabled: false, sensitivity: 50 },
    alarmTriggeredAt: null,
    alarmSettings: { isEnabled: false },
    leakDetectedAt: null,
    externalLeakDetectedAt: null,
    leakSettings: { isInternalEnabled: false, isExternalEnabled: false },
    tamperingDetectedAt: null,
    wirelessConnectionState: wireless(95),
    featureFlags: { open: { channelCount: 1 }, tamper: { channelCount: 1 } },
    glassBreakSettings: { isEnabled: false },
    ...overrides,
  };
}

const entrySensor = (o = {}) => sensor(o);

const motionSensor = (o = {}) =>
  sensor({
    id: 'motion1',
    name: 'Hallway',
    mountType: 'none',
    isOpened: null,
    motionSettings: { isEnabled: true, sensitivity: 80 },
    featureFlags: { motion: { channelCount: 1 }, tamper: { channelCount: 1 } },
    ...o,
  });

/** Environmental sensor: temperature, humidity, light, and a leak probe. */
const environmentalSensor = (o = {}) =>
  sensor({
    id: 'env1',
    name: 'Basement',
    mountType: 'none',
    isOpened: null,
    stats: { light: { value: 120, status: 'neutral' }, humidity: { value: 55, status: 'safe' }, temperature: { value: 19.5, status: 'safe' } },
    temperatureSettings: { isEnabled: true, margin: 0.5 },
    humiditySettings: { isEnabled: true, margin: 1 },
    lightSettings: { isEnabled: true, margin: 10 },
    featureFlags: { temperature: { channelCount: 1 }, humidity: { channelCount: 1 }, light: { channelCount: 1 }, waterLeak: { channelCount: 2 } },
    ...o,
  });

const smokeSensor = (o = {}) =>
  sensor({
    id: 'smoke1',
    name: 'Kitchen',
    mountType: 'none',
    isOpened: null,
    featureFlags: { smoke: { channelCount: 1 } },
    ...o,
  });

const glassBreakSensor = (o = {}) =>
  sensor({
    id: 'glass1',
    name: 'Living room',
    mountType: 'none',
    isOpened: null,
    glassBreakSettings: { isEnabled: true, sensitivity: 50 },
    featureFlags: {},
    ...o,
  });

const siren = (o = {}) => ({
  id: 'siren1',
  modelKey: 'siren',
  state: 'CONNECTED',
  name: 'Siren',
  mac: '112233445566',
  volume: 100,
  ledSettings: { isEnabled: true },
  sirenStatus: { isActive: false },
  connectionType: 'lora',
  wirelessConnectionState: wireless(80),
  ...o,
});

const relay = (o = {}) => ({
  id: 'relay1',
  modelKey: 'relay',
  state: 'CONNECTED',
  name: 'Gate relay',
  mac: '665544332211',
  ledSettings: { isEnabled: true },
  outputs: [
    { id: 1, name: 'Gate', type: 'gate', state: 'off' },
    { id: 2, name: null, type: 'custom', state: 'on' },
  ],
  inputs: [{ id: 1, name: 'Gate open', state: 'off' }],
  ...o,
});

const alarmHub = (o = {}) => ({
  id: 'hub1',
  modelKey: 'linkstation',
  state: 'CONNECTED',
  name: 'Alarm Hub',
  mac: 'AA0000000001',
  isAlarmHub: true,
  ledSettings: { isEnabled: true },
  alarmHub: {
    cover: { status: 'close' },
    input: {
      1: { enable: 'on', type: 'nc', status: 'normal', name: 'Back door', inputType: 'ENTRY' },
      2: { enable: 'on', type: 'no', status: 'normal', name: 'Garage PIR', inputType: 'MOTION' },
      3: { enable: 'on', type: 'nc', status: 'normal', name: null, inputType: 'SMOKE' },
      4: { enable: 'off', type: 'nc', status: 'normal', name: 'Unused', inputType: 'ENTRY' },
    },
    output: {},
  },
  ...o,
});

/** Action Button (USL-Button): a fob with a single button. */
const actionButton = (o = {}) => ({
  id: 'button1',
  modelKey: 'fob',
  state: 'DISCONNECTED',
  name: 'Bedside button',
  mac: '0A0B0C0D0E0F',
  awayState: 'RECENTLY_SEEN',
  buttonLabels: 'securityActions',
  featureFlags: { buttons: ['main'], hasKeypad: false },
  wirelessConnectionState: wireless(100),
  ...o,
});

const keyFob = (o = {}) =>
  actionButton({ id: 'fob1', name: 'Key fob', featureFlags: { buttons: ['arm', 'night', 'disarm', 'panic', 'right', 'left'], hasKeypad: false }, ...o });

module.exports = { actionButton, keyFob, sensor, entrySensor, motionSensor, environmentalSensor, smokeSensor, glassBreakSensor, siren, relay, alarmHub };
