'use strict';
const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const { SensorAccessory, SirenAccessory, RelayAccessory, AlarmHubAccessory, sirenDuration, deepMerge } = require('../lib/accessories/devices');
const { Service: S, Characteristic: C, FakeAccessory, HapStatusError, fakePlatform } = require('./helpers/fake-hap');
const P = require('./helpers/payloads');

const make = (Cls, device, cfg, client) => {
  const platform = fakePlatform(cfg, client);
  const acc = new FakeAccessory(device.name, `uuid:${device.id}`);
  const h = new Cls(platform, acc, device);
  return { platform, acc, h };
};

/* Sensors: which services ------------------------------------------------- */

test('entry sensor: contact + battery, open/closed and tamper', () => {
  const { acc, h } = make(SensorAccessory, P.entrySensor());
  assert.deepEqual(acc.serviceKeys(), ['Battery/', 'ContactSensor/']);
  const contact = acc.getService(S.ContactSensor);
  assert.equal(contact.get(C.ContactSensorState), C.ContactSensorState.CONTACT_DETECTED);
  h.update({ isOpened: true });
  assert.equal(contact.get(C.ContactSensorState), C.ContactSensorState.CONTACT_NOT_DETECTED);
  assert.equal(h.tampered, false);
  h.update({ tamperingDetectedAt: 1765650000000 });
  assert.equal(h.tampered, true);
  assert.equal(contact.get(C.StatusTampered), C.StatusTampered.TAMPERED);
  assert.equal(acc.getService(S.Battery).get(C.BatteryLevel), 95);
});

test('motion sensor: no contact service even though the API sends isOpened', () => {
  const { acc, h } = make(SensorAccessory, P.motionSensor({ isOpened: false }));
  assert.deepEqual(acc.serviceKeys(), ['Battery/', 'MotionSensor/motion']);
  const motion = acc.getServiceById(S.MotionSensor, 'motion');
  assert.equal(motion.get(C.MotionDetected), false);
  h.update({ isMotionDetected: true, motionDetectedAt: 1 });
  assert.equal(motion.get(C.MotionDetected), true);
  h.update({ isMotionDetected: false });
  assert.equal(motion.get(C.MotionDetected), false);
});

test('motion disabled in Protect hides the motion service', () => {
  const { acc } = make(SensorAccessory, P.motionSensor({ motionSettings: { isEnabled: false } }));
  assert.deepEqual(acc.serviceKeys(), ['Battery/']);
});

test('environmental sensor: temperature, humidity, light; leak only when a probe is enabled', () => {
  const { acc, h } = make(SensorAccessory, P.environmentalSensor());
  assert.deepEqual(acc.serviceKeys(), ['Battery/', 'HumiditySensor/', 'LightSensor/', 'TemperatureSensor/']);
  assert.equal(acc.getService(S.TemperatureSensor).get(C.CurrentTemperature), 19.5);
  assert.equal(acc.getService(S.HumiditySensor).get(C.CurrentRelativeHumidity), 55);
  assert.equal(acc.getService(S.LightSensor).get(C.CurrentAmbientLightLevel), 120);
  h.update({ leakSettings: { isExternalEnabled: true } });
  assert.ok(acc.getService(S.LeakSensor));
  h.update({ externalLeakDetectedAt: 1765650000000 });
  assert.equal(acc.getService(S.LeakSensor).get(C.LeakDetected), C.LeakDetected.LEAK_DETECTED);
});

test('exposeEnvironment: false keeps only the alarm-relevant services', () => {
  const { acc } = make(SensorAccessory, P.environmentalSensor(), { exposeEnvironment: false });
  assert.deepEqual(acc.serviceKeys(), ['Battery/']);
});

test('leak mount: leak sensor only, environmental metrics suppressed', () => {
  const { acc, h } = make(SensorAccessory, P.environmentalSensor({ mountType: 'leak', motionSettings: { isEnabled: true } }));
  assert.deepEqual(acc.serviceKeys(), ['Battery/', 'LeakSensor/']);
  const leak = acc.getService(S.LeakSensor);
  assert.equal(leak.get(C.LeakDetected), C.LeakDetected.LEAK_NOT_DETECTED);
  h.update({ leakDetectedAt: 1765650000000 });
  assert.equal(leak.get(C.LeakDetected), C.LeakDetected.LEAK_DETECTED);
  h.update({ leakDetectedAt: null });
  assert.equal(leak.get(C.LeakDetected), C.LeakDetected.LEAK_NOT_DETECTED);
});

test('mount type changed in Protect: services follow without a restart', () => {
  const { acc, h } = make(SensorAccessory, P.entrySensor({ featureFlags: { open: {}, waterLeak: {} } }));
  assert.deepEqual(acc.serviceKeys(), ['Battery/', 'ContactSensor/']);
  h.update({ mountType: 'leak' });
  assert.deepEqual(acc.serviceKeys(), ['Battery/', 'LeakSensor/']);
  h.update({ mountType: 'window' });
  assert.deepEqual(acc.serviceKeys(), ['Battery/', 'ContactSensor/']);
});

test('older firmware without mountType: falls back to the "open" capability', () => {
  const { acc } = make(SensorAccessory, P.entrySensor({ mountType: undefined }));
  assert.ok(acc.getService(S.ContactSensor));
});

test('featureFlags null (UP-AirQuality on 7.2) does not crash', () => {
  const { acc } = make(SensorAccessory, P.sensor({ mountType: 'none', isOpened: null, featureFlags: null }));
  assert.deepEqual(acc.serviceKeys(), ['Battery/']);
});

test('battery level and low battery from wirelessConnectionState when batteryStatus is missing', () => {
  const { acc } = make(SensorAccessory, P.entrySensor({ batteryStatus: undefined, wirelessConnectionState: { batteryStatus: { percentage: 7, isLow: true } } }));
  const b = acc.getService(S.Battery);
  assert.equal(b.get(C.BatteryLevel), 7);
  assert.equal(b.get(C.StatusLowBattery), C.StatusLowBattery.BATTERY_LEVEL_LOW);
  assert.equal(acc.getService(S.ContactSensor).get(C.StatusLowBattery), C.StatusLowBattery.BATTERY_LEVEL_LOW);
});

test('offline sensor reports StatusActive false', () => {
  const { acc, h } = make(SensorAccessory, P.entrySensor());
  h.update({ state: 'DISCONNECTED' });
  assert.equal(acc.getService(S.ContactSensor).get(C.StatusActive), false);
});

/* Sensors: events --------------------------------------------------------- */

const alarm = (alarmType, end = null) => ({ type: 'sensorAlarm', device: 'smoke1', start: 1, end, metadata: { alarmType: { text: alarmType } } });

const danger = (id, end = null, alarmType = 'smoke') => ({ ...alarm(alarmType, end), id });

test('smoke and CO alarms follow sensorAlarm start and end', () => {
  const { acc, h } = make(SensorAccessory, P.smokeSensor());
  assert.deepEqual(acc.serviceKeys(), ['Battery/', 'CarbonMonoxideSensor/', 'SmokeSensor/']);
  const smoke = acc.getService(S.SmokeSensor);
  const co = acc.getService(S.CarbonMonoxideSensor);
  h.onEvent(alarm('smoke'));
  assert.equal(smoke.get(C.SmokeDetected), C.SmokeDetected.SMOKE_DETECTED);
  assert.equal(co.get(C.CarbonMonoxideDetected), C.CarbonMonoxideDetected.CO_LEVELS_NORMAL);
  h.onEvent(alarm('CO'));
  assert.equal(co.get(C.CarbonMonoxideDetected), C.CarbonMonoxideDetected.CO_LEVELS_ABNORMAL);
  h.onEvent(alarm('smoke', 2));
  h.onEvent(alarm('CO', 2));
  assert.equal(smoke.get(C.SmokeDetected), C.SmokeDetected.SMOKE_NOT_DETECTED);
  assert.equal(co.get(C.CarbonMonoxideDetected), C.CarbonMonoxideDetected.CO_LEVELS_NORMAL);
});

const HOUR = 60 * 60_000;
const withTimers = (fn) => () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const real = performance.now;
  let offset = 0;
  performance.now = () => real.call(performance) + offset;
  const tick = (ms) => { offset += ms; mock.timers.tick(ms); };
  try {
    const { acc, h, platform } = make(SensorAccessory, P.smokeSensor());
    fn({ h, tick, platform, shown: () => acc.getService(S.SmokeSensor).get(C.SmokeDetected) === C.SmokeDetected.SMOKE_DETECTED });
  } finally {
    performance.now = real;
    mock.timers.reset();
  }
};

test('a smoke alarm never clears because of time alone', withTimers(({ h, tick, shown }) => {
  h.onEvent(danger('e1'));
  h.update({ stats: {} }); // an update without news of the alarm
  tick(24 * HOUR);
  h.update({ alarmTriggeredAt: null }); // never reported by this sensor: says nothing
  assert.equal(shown(), true);
  h.onEvent(danger('e1', 2));
  assert.equal(shown(), false);
}));

test('two overlapping smoke events: the alarm lasts until both have ended', withTimers(({ h, shown }) => {
  h.onEvent(danger('e1'));
  h.onEvent(danger('e2'));
  h.onEvent(danger('e1', 2));
  h.onEvent(danger('e1', 2));
  assert.equal(shown(), true);
  h.onEvent(danger('e2', 3));
  assert.equal(shown(), false);
}));

test('alarmTriggeredAt back to null ends the alarm, but not in the first seconds', withTimers(({ h, tick, shown }) => {
  h.onEvent(danger('e1'));
  h.update({ alarmTriggeredAt: 1 });
  h.update({ alarmTriggeredAt: null }); // a list requested before the alarm
  assert.equal(shown(), true);
  tick(31_000);
  h.update({ alarmTriggeredAt: null });
  assert.equal(shown(), false);
  h.onEvent(danger('e1', 2)); // its end event, late: no new alarm
  assert.equal(shown(), false);
}));

test('a smoke alarm already over when it arrives shows for a moment', withTimers(({ h, tick, shown }) => {
  h.onEvent(danger('e1', 2));
  assert.equal(shown(), true);
  tick(30_000);
  assert.equal(shown(), false);
  h.onEvent(danger('e1', 2));
  assert.equal(shown(), false);
  h.onEvent(danger('e2', 3));
  h.onEvent(danger('e3')); // a lasting alarm during that moment
  tick(30_000);
  assert.equal(shown(), true);
}));

test('a new alarm reported by the sensor only (event lost) shows as smoke', withTimers(({ h, tick, shown }) => {
  const { h: old } = make(SensorAccessory, P.smokeSensor({ alarmTriggeredAt: 1 })); // read at startup: may be old
  old.update({ alarmTriggeredAt: 1 });
  tick(5000);
  assert.equal(old.smoke, false);
  h.update({ alarmTriggeredAt: 6 });
  h.onEvent(danger('e1', null, 'CO')); // the event says which alarm
  tick(5000);
  assert.deepEqual([h.smoke, h.co], [false, true]);
  h.onEvent(danger('e1', 7, 'CO'));
  h.update({ alarmTriggeredAt: null });
  h.update({ alarmTriggeredAt: 8 });
  tick(5000);
  assert.deepEqual([h.smoke, h.co], [true, false]);
  tick(31_000);
  h.update({ alarmTriggeredAt: null });
  assert.equal(shown(), false);
}));

test('an alarm going on survives a restart of Homebridge, and its end still clears it', () => {
  const restart = (acc, triggeredAt) => {
    const platform = fakePlatform();
    platform.events = new Map();
    // The cache of Homebridge is JSON.
    acc.context = JSON.parse(JSON.stringify(acc.context));
    return { platform, h: new SensorAccessory(platform, acc, P.smokeSensor({ alarmTriggeredAt: triggeredAt })) };
  };
  const first = make(SensorAccessory, P.smokeSensor());
  first.h.onEvent(danger('e1', null, 'CO'));
  first.h.update({ alarmTriggeredAt: 6 });
  const { platform, h } = restart(first.acc, 6);
  assert.deepEqual([h.smoke, h.co], [false, true]);
  assert.equal(platform.events.get('e1').device, 'smoke1');
  h.onEvent(danger('e1', 9, 'CO'));
  assert.equal(h.co, false);
  // Over, but the sensor keeps the time of the alarm: not shown again.
  assert.deepEqual([restart(first.acc, 6).h.smoke, restart(first.acc, 6).h.co], [false, false]);
  // A new alarm while Homebridge was stopped.
  const later = restart(first.acc, 20).h;
  assert.equal(later.smoke, true);
  // Over while Homebridge was stopped.
  assert.equal(restart(first.acc, null).h.smoke, false);
});

test('first start with a detector: only a recent alarm time counts', () => {
  assert.equal(make(SensorAccessory, P.smokeSensor({ alarmTriggeredAt: 1 })).h.smoke, false);
  assert.equal(make(SensorAccessory, P.smokeSensor({ alarmTriggeredAt: Date.now() - 60_000 })).h.smoke, true);
  assert.equal(make(SensorAccessory, P.smokeSensor()).h.smoke, false);
});

test('alarm types: letter case does not matter, unknown ones are logged', () => {
  const { h, platform } = make(SensorAccessory, P.smokeSensor());
  h.onEvent(danger('e1', null, 'Smoke'));
  h.onEvent(danger('e2', null, 'co'));
  assert.deepEqual([h.smoke, h.co], [true, true]);
  h.onEvent(danger('e3', null, 'heat\n'));
  assert.ok(platform.logs.some(([l, m]) => l === 'warn' && m.includes('unknown alarm type "heat?"')));
});

test('after a cut of the event stream, an alarm lasts while the sensor reports it, else an hour', withTimers(({ h, tick, shown }) => {
  h.eventsInterrupted(); // no alarm: nothing to do
  h.onEvent(danger('e1'));
  h.update({ alarmTriggeredAt: 1 });
  h.eventsInterrupted();
  tick(3 * HOUR);
  assert.equal(shown(), true);
  h.update({ alarmTriggeredAt: null });
  assert.equal(shown(), false);
  h.onEvent(danger('e2'));
  h.eventsInterrupted();
  tick(HOUR - 1);
  assert.equal(shown(), true);
  tick(1);
  assert.equal(shown(), false);
}));

test('smoke detector faults show as StatusFault', () => {
  const { acc, h } = make(SensorAccessory, P.smokeSensor());
  h.onEvent({ type: 'sensorSmokeFault', device: 'smoke1', start: 1 });
  assert.equal(acc.getService(S.SmokeSensor).get(C.StatusFault), C.StatusFault.GENERAL_FAULT);
  assert.equal(acc.getService(S.CarbonMonoxideSensor).get(C.StatusFault), C.StatusFault.NO_FAULT);
  h.onEvent({ type: 'sensorCoFault', device: 'smoke1', start: 1 });
  assert.equal(acc.getService(S.CarbonMonoxideSensor).get(C.StatusFault), C.StatusFault.GENERAL_FAULT);
  h.onEvent({ type: 'sensorSmokeFault', device: 'smoke1', start: 1, end: 2 });
  assert.equal(acc.getService(S.SmokeSensor).get(C.StatusFault), C.StatusFault.NO_FAULT);
  // End of life and fault are separate.
  h.onEvent({ type: 'sensorSmokeEndOfLife', device: 'smoke1', start: 3 });
  h.onEvent({ type: 'sensorSmokeFault', device: 'smoke1', start: 3 });
  h.onEvent({ type: 'sensorSmokeFault', device: 'smoke1', start: 3, end: 4 });
  assert.equal(acc.getService(S.SmokeSensor).get(C.StatusFault), C.StatusFault.GENERAL_FAULT);
});

test('glass break is momentary', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { acc, h } = make(SensorAccessory, P.glassBreakSensor(), { momentaryResetSeconds: 30 });
    assert.deepEqual(acc.serviceKeys(), ['Battery/', 'MotionSensor/glass']);
    const glass = acc.getServiceById(S.MotionSensor, 'glass');
    h.onEvent({ ...alarm('glassBreak'), device: 'glass1' });
    assert.equal(glass.get(C.MotionDetected), true);
    h.onEvent({ ...alarm('glassBreak', 2), device: 'glass1' }); // end does not cut the momentary window short
    assert.equal(glass.get(C.MotionDetected), true);
    mock.timers.tick(30_000);
    assert.equal(glass.get(C.MotionDetected), false);
  } finally {
    mock.timers.reset();
  }
});

test('unrelated events are ignored', () => {
  const { platform, h } = make(SensorAccessory, P.smokeSensor());
  h.onEvent({ type: 'sensorOpened', device: 'smoke1', start: 1 });
  h.onEvent(alarm('sensorButtonPress'));
  assert.equal(h.smoke, false);
  assert.equal(platform.logs.length, 0);
});

/* Siren ------------------------------------------------------------------- */

test('sirenDuration snaps to 5/10/20/30 s', () => {
  assert.deepEqual([5, 10, 20, 30, 1, 7, 25, 60, 0, -1, 'x', undefined].map(sirenDuration), [5, 10, 20, 30, 5, 10, 30, 30, 30, 30, 30, 30]);
});

test('siren switch plays through the API; stopping is refused by default', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const client = { playSiren: async (...a) => calls.push(['play', ...a]), stopSiren: async (...a) => calls.push(['stop', ...a]) };
  const { acc, platform } = make(SirenAccessory, P.siren(), { sirenDuration: 20 }, client);
  assert.deepEqual(acc.serviceKeys(), ['Battery/', 'Switch/']);
  const on = acc.getService(S.Switch).getCharacteristic(C.On);
  await on.setHandler(true);
  // A switch needs no authentication: "Hey Siri, turn off the siren" must not silence an alarm.
  await assert.rejects(on.setHandler(false), HapStatusError);
  assert.deepEqual(calls, [['play', 'siren1', 20]]);
  assert.ok(platform.logs.some(([l, m]) => l === 'warn' && m.includes('sirenSwitchCanStop')));
});

test('sirenSwitchCanStop: the siren switch can stop the siren', async () => {
  const calls = [];
  const client = { playSiren: async (...a) => calls.push(['play', ...a]), stopSiren: async (...a) => calls.push(['stop', ...a]) };
  const { acc } = make(SirenAccessory, P.siren(), { sirenDuration: 20, sirenSwitchCanStop: true }, client);
  const on = acc.getService(S.Switch).getCharacteristic(C.On);
  await on.setHandler(true);
  await on.setHandler(false);
  assert.deepEqual(calls, [['play', 'siren1', 20], ['stop', 'siren1']]);
});

test('siren API failure becomes a HomeKit communication error', async () => {
  const client = { playSiren: async () => { throw new Error('HTTP 500'); } };
  const { acc, platform } = make(SirenAccessory, P.siren(), {}, client);
  await assert.rejects(acc.getService(S.Switch).getCharacteristic(C.On).setHandler(true), (e) => e instanceof HapStatusError && e.hapStatus === -70402);
  assert.equal(platform.logs.at(-1)[0], 'error');
});

test('wired (PoE) siren without battery has no Battery service', () => {
  const { acc } = make(SirenAccessory, P.siren({ connectionType: 'ucp4', wirelessConnectionState: undefined }));
  assert.deepEqual(acc.serviceKeys(), ['Switch/']);
});

test('siren switch turns itself off when a timed run ends (duration in ms)', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try {
    const { acc, h } = make(SirenAccessory, P.siren());
    const sw = acc.getService(S.Switch);
    assert.equal(sw.get(C.On), false);
    h.update({ sirenStatus: { isActive: true, activatedAt: 1_000_000, duration: 10_000 } });
    assert.equal(sw.get(C.On), true);
    mock.timers.tick(10_499);
    assert.equal(sw.get(C.On), true);
    mock.timers.tick(1);
    assert.equal(sw.get(C.On), false);
    // A run that already ended before we heard of it shows as off.
    h.update({ sirenStatus: { isActive: true, activatedAt: 1_000_000, duration: 5_000 } });
    assert.equal(sw.get(C.On), false);
    // Manual stop: isActive false even if the timing fields are left populated.
    h.update({ sirenStatus: { isActive: false, activatedAt: Date.now(), duration: 30_000 } });
    assert.equal(sw.get(C.On), false);
  } finally {
    mock.timers.reset();
  }
});

/* Relay ------------------------------------------------------------------- */

test('relay: outputs are switches, inputs are contact sensors', async () => {
  const calls = [];
  const client = { setRelayOutput: async (...a) => calls.push(a) };
  const { acc, h } = make(RelayAccessory, P.relay(), { relayOutputsControl: true }, client);
  assert.deepEqual(acc.serviceKeys(), ['ContactSensor/in-1', 'Switch/out-1', 'Switch/out-2']);
  assert.equal(acc.getServiceById(S.Switch, 'out-1').get(C.On), false);
  assert.equal(acc.getServiceById(S.Switch, 'out-2').get(C.On), true);
  assert.equal(acc.getServiceById(S.Switch, 'out-2').displayName, 'Gate relay sortie 2');
  await acc.getServiceById(S.Switch, 'out-1').getCharacteristic(C.On).setHandler(true);
  assert.deepEqual(calls, [['relay1', 1, true]]);
  h.update({ inputs: [{ id: 1, name: 'Gate open', state: 'on' }] });
  assert.equal(acc.getServiceById(S.ContactSensor, 'in-1').get(C.ContactSensorState), C.ContactSensorState.CONTACT_NOT_DETECTED);
});

test('relay outputs are read-only by default (a switch needs no authentication)', async () => {
  const calls = [];
  const client = { setRelayOutput: async (...a) => calls.push(a) };
  const { acc, platform } = make(RelayAccessory, P.relay(), {}, client);
  const out = acc.getServiceById(S.Switch, 'out-1').getCharacteristic(C.On);
  await assert.rejects(out.setHandler(true), (e) => e instanceof HapStatusError && e.hapStatus === -70412);
  await assert.rejects(out.setHandler(false), HapStatusError);
  assert.deepEqual(calls, []);
  assert.ok(platform.logs.some(([l, m]) => l === 'warn' && m.includes('relayOutputsControl')));
});

/* Alarm Hub --------------------------------------------------------------- */

test('alarm hub: one service per enabled zone, by zone type', () => {
  const { acc, h } = make(AlarmHubAccessory, P.alarmHub());
  assert.deepEqual(acc.serviceKeys(), ['ContactSensor/zone-1', 'MotionSensor/zone-2', 'SmokeSensor/zone-3']);
  assert.equal(acc.getServiceById(S.SmokeSensor, 'zone-3').displayName, 'Zone 3');
  h.update({ alarmHub: { input: { 1: { status: 'alarm' }, 2: { status: 'alarm' } } } });
  assert.equal(acc.getServiceById(S.ContactSensor, 'zone-1').get(C.ContactSensorState), C.ContactSensorState.CONTACT_NOT_DETECTED);
  assert.equal(acc.getServiceById(S.MotionSensor, 'zone-2').get(C.MotionDetected), true);
  h.update({ alarmHub: { input: { 3: { status: 'cut' } } } });
  assert.equal(acc.getServiceById(S.SmokeSensor, 'zone-3').get(C.StatusFault), C.StatusFault.GENERAL_FAULT);
  assert.equal(h.tampered, false);
  h.update({ alarmHub: { cover: { status: 'open' } } });
  assert.equal(h.tampered, true);
});

/* deepMerge --------------------------------------------------------------- */

test('deepMerge: objects merge, arrays and nulls replace', () => {
  assert.deepEqual(deepMerge({ a: { b: 1, c: 2 }, l: [1, 2], n: 1 }, { a: { c: 3 }, l: [3], n: null }), { a: { b: 1, c: 3 }, l: [3], n: null });
});
