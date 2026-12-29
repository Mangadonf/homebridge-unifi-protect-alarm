"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AlarmHubAccessory = exports.RelayAccessory = exports.SirenAccessory = exports.SensorAccessory = exports.DeviceAccessory = void 0;
exports.deepMerge = deepMerge;
exports.sirenDuration = sirenDuration;
exports.firmware = firmware;
exports.setFirmware = setFirmware;
exports.restoreFirmware = restoreFirmware;
exports.serialFromMac = serialFromMac;
const types_1 = require("../protect/types");
/** Alarm types of the official API that are handled elsewhere, or that say nothing to Home. */
const OTHER_ALARMS = new Set(['sensorButtonPress', 'tamper', 'short', 'cut']);
/** First start with a detector: an older alarm time is not taken for an alarm going on. */
const RECENT_ALARM_MS = 60 * 60_000;
/** Time left to the event of an alarm that the state of the sensor reports first. */
const EVENT_WAIT_MS = 5_000;
/** A smoke or CO alarm younger than this is not cleared by the state of the sensor. */
const DANGER_MIN_MS = 30_000;
/** Fallback end of a smoke or CO alarm, only after a cut of the event stream. */
const LOST_END_MS = 60 * 60_000;
/** Shared plumbing for every Protect device exposed to HomeKit. */
class DeviceAccessory {
    platform;
    accessory;
    /** Services in use: "UUID/subtype" → { svc, label }, label() being the name Protect gives it now. */
    used = new Map();
    device;
    constructor(platform, accessory, device) {
        this.platform = platform;
        this.accessory = accessory;
        this.device = device;
        const { Service: S, Characteristic: C } = platform.api.hap;
        accessory
            .getService(S.AccessoryInformation)
            .setCharacteristic(C.Manufacturer, 'Ubiquiti')
            .setCharacteristic(C.Model, device.marketName || device.type || device.modelKey)
            .setCharacteristic(C.SerialNumber, device.mac || device.id);
        this.refreshFirmware();
        this.syncNames();
    }
    /**
     * The official API does not report device firmware versions: show the UniFi Protect version
     * instead, like the security system. Left as it was when neither is known.
     */
    refreshFirmware() {
        const version = this.device.firmwareVersion || this.platform.consoleInfo?.version;
        if (version) {
            setFirmware(this.platform.api, this.accessory, firmware(version));
        }
    }
    get id() {
        return this.device.id;
    }
    get name() {
        return this.device.name || this.accessory.displayName;
    }
    /** True while the device reports tampering (feeds the security system StatusTampered). */
    get tampered() {
        return false;
    }
    get online() {
        return !this.device.state || this.device.state === 'CONNECTED';
    }
    /** Health summary for the logs and the security system: online, low battery, tampered. */
    health() {
        return { online: this.online, lowBattery: this.battery().isLow, tampered: this.tampered };
    }
    /** Get or add a service. `label` is a function, so that the service follows a rename in Protect. */
    ensure(type, label, subtype) {
        const key = `${type.UUID}/${subtype ?? ''}`;
        const name = label();
        const existing = subtype ? this.accessory.getServiceById(type, subtype) : this.accessory.services.find((x) => x.UUID === type.UUID && !x.subtype);
        if (existing) {
            this.used.set(key, { svc: existing, label });
            this.renameService(existing, name);
            return existing;
        }
        const svc = this.accessory.addService(type, name, subtype ?? '');
        const C = this.platform.api.hap.Characteristic;
        if (!svc.testCharacteristic(C.ConfiguredName)) {
            svc.addOptionalCharacteristic(C.ConfiguredName);
        }
        svc.setCharacteristic(C.ConfiguredName, name);
        this.used.set(key, { svc, label });
        return svc;
    }
    /** Follow the names set in Protect: the accessory, then each of its services. */
    syncNames() {
        const { name } = this.device;
        const old = this.accessory.displayName;
        if (name && name !== old) {
            renameAccessory(this.platform.api, this.accessory, name);
            this.platform.log.info(`Renamed "${old}" to "${name}"`);
            this.platform.api.updatePlatformAccessories([this.accessory]);
        }
        for (const { svc, label } of this.used.values()) {
            this.renameService(svc, label());
        }
    }
    /** Rename a service, unless its name was changed in Apple Home: that one is kept. */
    renameService(svc, name) {
        const old = svc.displayName;
        if (name === old) {
            return;
        }
        const C = this.platform.api.hap.Characteristic;
        const shown = svc.getCharacteristic(C.ConfiguredName).value;
        svc.displayName = name;
        svc.updateCharacteristic(C.Name, name);
        if (!shown || shown === hapString(old)) {
            svc.updateCharacteristic(C.ConfiguredName, name);
        }
        this.platform.api.updatePlatformAccessories([this.accessory]);
    }
    /** Remove services restored from cache that the device no longer needs. */
    prune() {
        const S = this.platform.api.hap.Service;
        for (const svc of [...this.accessory.services]) {
            if (svc.UUID === S.AccessoryInformation.UUID) {
                continue;
            }
            if (!this.used.has(`${svc.UUID}/${svc.subtype ?? ''}`)) {
                this.accessory.removeService(svc);
            }
        }
    }
    update(patch) {
        this.device = deepMerge(this.device, patch);
        this.reconcile();
        this.syncNames();
        this.refresh();
        this.refreshFirmware();
    }
    /** Add or remove services when the device's capabilities change (overridden where needed). */
    reconcile() {
        // optional
    }
    /** Battery percentage and low flag, wherever this device family reports them. */
    battery() {
        const st = this.device.batteryStatus ?? this.device.wirelessConnectionState?.batteryStatus;
        return { percentage: st?.percentage ?? undefined, isLow: !!st?.isLow, present: st != null && (st.percentage != null || st.isLow != null) };
    }
    /** Keeps a Battery service in step with battery(). */
    refreshBattery() {
        const { Service: S, Characteristic: C } = this.platform.api.hap;
        const svc = this.accessory.getService(S.Battery);
        if (!svc) {
            return;
        }
        const b = this.battery();
        if (b.percentage != null) {
            svc.updateCharacteristic(C.BatteryLevel, Math.max(0, Math.min(100, b.percentage)));
        }
        svc.updateCharacteristic(C.StatusLowBattery, b.isLow ? C.StatusLowBattery.BATTERY_LEVEL_LOW : C.StatusLowBattery.BATTERY_LEVEL_NORMAL);
        svc.updateCharacteristic(C.ChargingState, C.ChargingState.NOT_CHARGEABLE);
    }
    onEvent(_event) {
        // optional
    }
    /** The event stream is back after a cut: events may have been lost. */
    eventsInterrupted() {
        // optional
    }
}
exports.DeviceAccessory = DeviceAccessory;
/* ------------------------------------------------------------------------ */
/**
 * SuperLink / BLE sensors: Entry, Motion, Glass Break, Environmental / Leak, Smoke & CO.
 *
 * Field names and rules follow the official Protect integration API (`GET /v1/sensors`):
 * `featureFlags` is a map of capability objects ({ channelCount }), an absent key meaning
 * "not supported"; leak mounts suppress the environmental and motion metrics.
 */
class SensorAccessory extends DeviceAccessory {
    /** Smoke and CO alarms going on: kind → { ids: open events, since, triggered: alarmTriggeredAt was seen }. */
    dangers = new Map();
    /** Smoke fault and end of life have separate events: the end of one does not end the other. */
    smokeFaults = new Set();
    coFault = false;
    glassBreak = false;
    glassTimer;
    /** Smoke and CO alarms shown so far. */
    dangerCount = 0;
    /** Smoke and CO events already ended. */
    endedDangers = new Set();
    capsKey = '';
    constructor(platform, accessory, device) {
        super(platform, accessory, device);
        this.reconcile();
        this.refresh();
        this.restoreDangers();
    }
    has(flag) {
        const ff = this.device.featureFlags ?? {};
        return ff[flag] != null && ff[flag] !== false;
    }
    caps() {
        const d = this.device;
        const env = !!this.platform.cfg.exposeEnvironment;
        const mount = d.mountType ?? '';
        const leakMount = mount === 'leak';
        const knowsMount = ['none', 'leak', 'door', 'window', 'garage'].includes(mount);
        const enabled = (settings, flag) => (settings?.isEnabled ?? this.has(flag)) === true;
        return {
            // A contact only makes sense on a door, window or garage mount. Without a known mount
            // type (older firmware), fall back to the "open" capability.
            contact: ['door', 'window', 'garage'].includes(mount) || (!knowsMount && this.has('open')),
            motion: !leakMount && (d.motionSettings?.isEnabled ?? this.has('motion')) === true,
            glassBreak: !leakMount && d.glassBreakSettings?.isEnabled === true,
            leak: leakMount ||
                ((this.has('waterLeak') || this.has('water_leak')) && (!!d.leakSettings?.isInternalEnabled || !!d.leakSettings?.isExternalEnabled)),
            smoke: this.has('smoke'),
            temperature: env && !leakMount && (enabled(d.temperatureSettings, 'temperature') || d.stats?.temperature?.value != null),
            humidity: env && !leakMount && (enabled(d.humiditySettings, 'humidity') || d.stats?.humidity?.value != null),
            light: env && !leakMount && (enabled(d.lightSettings, 'light') || d.stats?.light?.value != null),
            battery: this.battery().present,
        };
    }
    /** (Re)build the services when the capabilities change, e.g. a new mount type set in Protect. */
    reconcile() {
        const c = this.caps();
        const key = JSON.stringify(c);
        if (key === this.capsKey) {
            return;
        }
        const first = this.capsKey === '';
        this.capsKey = key;
        if (!first) {
            this.platform.log.info(`${this.name}: capabilities changed, updating services`);
        }
        const S = this.platform.api.hap.Service;
        this.used.clear();
        if (c.contact) {
            this.ensure(S.ContactSensor, () => this.name);
        }
        if (c.motion) {
            this.ensure(S.MotionSensor, () => `${this.name} mouvement`, 'motion');
        }
        if (c.glassBreak) {
            this.ensure(S.MotionSensor, () => `${this.name} bris de vitre`, 'glass');
        }
        if (c.leak) {
            this.ensure(S.LeakSensor, () => `${this.name} fuite`);
        }
        if (c.smoke) {
            this.ensure(S.SmokeSensor, () => `${this.name} fumée`);
            this.ensure(S.CarbonMonoxideSensor, () => `${this.name} CO`);
        }
        if (c.temperature) {
            this.ensure(S.TemperatureSensor, () => `${this.name} température`);
        }
        if (c.humidity) {
            this.ensure(S.HumiditySensor, () => `${this.name} humidité`);
        }
        if (c.light) {
            this.ensure(S.LightSensor, () => `${this.name} luminosité`);
        }
        if (c.battery) {
            this.ensure(S.Battery, () => `${this.name} batterie`);
        }
        this.prune();
    }
    get tampered() {
        return this.device.tamperingDetectedAt != null;
    }
    get smoke() {
        return this.dangers.has('smoke');
    }
    get co() {
        return this.dangers.has('CO');
    }
    update(patch) {
        const before = this.device.alarmTriggeredAt;
        this.device = deepMerge(this.device, patch);
        this.checkDangers();
        if (before === null && this.device.alarmTriggeredAt != null) {
            this.awaitDangerEvent(this.device.alarmTriggeredAt);
        }
        this.saveDangers();
        super.update({});
    }
    /** Keep the smoke and CO state with the accessory, for restoreDangers(). */
    saveDangers() {
        if (!this.has('smoke')) {
            return;
        }
        const open = [...this.dangers].map(([kind, { ids }]) => [kind, [...ids].filter((id) => typeof id === 'string')]);
        const saved = { open, triggeredAt: this.device.alarmTriggeredAt ?? null };
        if (JSON.stringify(saved) !== JSON.stringify(this.accessory.context.dangers)) {
            this.accessory.context.dangers = saved;
            this.platform.api.updatePlatformAccessories([this.accessory]);
        }
    }
    /** At startup: show an alarm that is still going on, whether it began before Homebridge stopped or since. */
    restoreDangers() {
        if (!this.has('smoke')) {
            return;
        }
        const saved = this.accessory.context.dangers;
        const now = this.device.alarmTriggeredAt ?? null;
        const before = saved?.triggeredAt ?? null;
        if (saved?.open?.length && (before === now || before === null)) {
            for (const [kind, ids] of saved.open) {
                const alarm = this.startDanger(kind);
                for (const id of ids) {
                    alarm.ids.add(id);
                    // The end frame only carries the id: the platform must know the event.
                    this.platform.events?.set(id, { id, modelKey: 'event', type: 'sensorAlarm', device: this.id, metadata: { alarmType: { text: kind } } });
                }
            }
            this.eventsInterrupted(); // its end may have been missed
        }
        else if (now !== null && (saved ? now !== before : Date.now() - now < RECENT_ALARM_MS)) {
            this.platform.log.warn(`${this.name}: the sensor reports a smoke or CO alarm that began while Homebridge was stopped: shown as smoke.`);
            this.startDanger('smoke');
        }
        this.saveDangers();
    }
    /**
     * The sensor reports a new alarm. Its event normally says which one; if it was lost (connection cut),
     * show smoke rather than nothing. An old value read at startup is not a new alarm.
     */
    awaitDangerEvent(triggeredAt) {
        const count = this.dangerCount;
        setTimeout(() => {
            if (this.dangerCount === count && !this.dangers.size && this.device.alarmTriggeredAt === triggeredAt) {
                this.platform.log.warn(`${this.name}: the sensor reports a smoke or CO alarm, but its event was not received: shown as smoke.`);
                this.startDanger('smoke').triggered = true;
            }
        }, EVENT_WAIT_MS);
    }
    /**
     * Smoke and CO: the alarm shows until Protect says that it is over, never because of time alone. The event
     * is "started or finished enduring an alarming state", so its end is the end of the alarm.
     */
    onDanger(kind, id, ended) {
        const current = this.dangers.get(kind);
        if (ended) {
            const known = current?.ids.delete(id);
            if (!known && (current || this.endedDangers.has(id))) {
                return; // the end of another alarm, or one already handled
            }
            this.rememberEnded(id);
            if (!known) {
                // Over before we heard of it: show it for a moment, so that Home notifies.
                const alarm = this.startDanger(kind);
                setTimeout(() => {
                    if (this.dangers.get(kind) === alarm && !alarm.ids.size) {
                        this.clearDangers([kind], 'ended');
                    }
                }, this.platform.cfg.momentaryResetSeconds * 1000);
            }
            else if (!current.ids.size) {
                this.clearDangers([kind], 'ended');
            }
            return;
        }
        (current ?? this.startDanger(kind)).ids.add(id);
        this.saveDangers();
    }
    startDanger(kind) {
        const alarm = { ids: new Set(), since: performance.now(), triggered: this.device.alarmTriggeredAt != null };
        this.dangers.set(kind, alarm);
        this.dangerCount++;
        this.platform.log.warn(`${this.name}: ${kind} detected`);
        this.refresh();
        return alarm;
    }
    /** So that a late or repeated end is not taken for a new alarm. */
    rememberEnded(id) {
        this.endedDangers.add(id);
        if (this.endedDangers.size > 50) {
            this.endedDangers.delete(this.endedDangers.values().next().value);
        }
    }
    clearDangers(kinds, reason) {
        for (const kind of kinds) {
            this.dangers.get(kind)?.ids.forEach((id) => this.rememberEnded(id));
            clearTimeout(this.dangers.get(kind)?.lostEndTimer);
            if (this.dangers.delete(kind)) {
                this.platform.log.info(`${this.name}: ${kind} ${reason}`);
            }
        }
        this.saveDangers();
        this.refresh();
    }
    /**
     * `alarmTriggeredAt` going back to null also ends the alarm, in case its end event was lost. Not in the first
     * seconds: a device list requested just before the alarm would clear it.
     */
    checkDangers() {
        const over = [];
        for (const [kind, alarm] of this.dangers) {
            if (this.device.alarmTriggeredAt != null) {
                alarm.triggered = true;
            }
            else if (alarm.triggered && performance.now() - alarm.since > DANGER_MIN_MS) {
                over.push(kind);
            }
        }
        if (over.length) {
            this.clearDangers(over, 'ended (reported by the sensor)');
        }
    }
    /**
     * The event stream was cut, so the end of an alarm may have been lost. If nothing else ends it and the
     * sensor does not report it any more, it clears after an hour rather than never.
     */
    eventsInterrupted() {
        for (const [kind, alarm] of this.dangers) {
            alarm.lostEndTimer ??= setTimeout(() => {
                alarm.lostEndTimer = undefined;
                if (this.device.alarmTriggeredAt != null) {
                    this.eventsInterrupted(); // still going on: look again in an hour
                    return;
                }
                this.platform.log.warn(`${this.name}: the end of the ${kind} alarm was not received after a lost connection. Check the detector.`);
                this.clearDangers([kind], 'cleared');
            }, LOST_END_MS);
        }
    }
    refresh() {
        const { Service: S, Characteristic: C } = this.platform.api.hap;
        const d = this.device;
        const a = this.accessory;
        const active = this.online;
        const tampered = this.tampered ? C.StatusTampered.TAMPERED : C.StatusTampered.NOT_TAMPERED;
        const low = this.battery().isLow ? C.StatusLowBattery.BATTERY_LEVEL_LOW : C.StatusLowBattery.BATTERY_LEVEL_NORMAL;
        // deviceHealth: an offline sensor also shows as a fault in Home, not only as inactive.
        const offline = !!this.platform.cfg.deviceHealth && !active;
        const fault = (svc, on) => svc?.updateCharacteristic(C.StatusFault, on || offline ? C.StatusFault.GENERAL_FAULT : C.StatusFault.NO_FAULT);
        const common = (svc) => {
            svc?.updateCharacteristic(C.StatusActive, active);
            svc?.updateCharacteristic(C.StatusTampered, tampered);
            svc?.updateCharacteristic(C.StatusLowBattery, low);
            fault(svc, false);
        };
        const contact = a.getService(S.ContactSensor);
        if (contact) {
            contact.updateCharacteristic(C.ContactSensorState, d.isOpened ? C.ContactSensorState.CONTACT_NOT_DETECTED : C.ContactSensorState.CONTACT_DETECTED);
            common(contact);
        }
        const motion = a.getServiceById(S.MotionSensor, 'motion');
        if (motion) {
            motion.updateCharacteristic(C.MotionDetected, !!d.isMotionDetected);
            common(motion);
        }
        const glass = a.getServiceById(S.MotionSensor, 'glass');
        if (glass) {
            glass.updateCharacteristic(C.MotionDetected, this.glassBreak);
            common(glass);
        }
        const leak = a.getService(S.LeakSensor);
        if (leak) {
            const wet = d.leakDetectedAt != null || d.externalLeakDetectedAt != null;
            leak.updateCharacteristic(C.LeakDetected, wet ? C.LeakDetected.LEAK_DETECTED : C.LeakDetected.LEAK_NOT_DETECTED);
            common(leak);
        }
        const smoke = a.getService(S.SmokeSensor);
        if (smoke) {
            smoke.updateCharacteristic(C.SmokeDetected, this.smoke ? C.SmokeDetected.SMOKE_DETECTED : C.SmokeDetected.SMOKE_NOT_DETECTED);
            common(smoke);
            fault(smoke, this.smokeFaults.size > 0);
        }
        const co = a.getService(S.CarbonMonoxideSensor);
        if (co) {
            co.updateCharacteristic(C.CarbonMonoxideDetected, this.co ? C.CarbonMonoxideDetected.CO_LEVELS_ABNORMAL : C.CarbonMonoxideDetected.CO_LEVELS_NORMAL);
            common(co);
            fault(co, this.coFault);
        }
        const temp = a.getService(S.TemperatureSensor);
        if (temp) {
            if (d.stats?.temperature?.value != null) {
                temp.updateCharacteristic(C.CurrentTemperature, Math.max(-270, Math.min(100, d.stats.temperature.value)));
            }
            temp.updateCharacteristic(C.StatusActive, active);
        }
        const hum = a.getService(S.HumiditySensor);
        if (hum) {
            if (d.stats?.humidity?.value != null) {
                hum.updateCharacteristic(C.CurrentRelativeHumidity, Math.max(0, Math.min(100, d.stats.humidity.value)));
            }
            hum.updateCharacteristic(C.StatusActive, active);
        }
        const light = a.getService(S.LightSensor);
        if (light) {
            if (d.stats?.light?.value != null) {
                light.updateCharacteristic(C.CurrentAmbientLightLevel, Math.max(0.0001, Math.min(100000, d.stats.light.value)));
            }
            light.updateCharacteristic(C.StatusActive, active);
        }
        this.refreshBattery();
    }
    /**
     * Events from /v1/subscribe/events, already merged by the platform (an "update" frame only
     * carries the changed fields, typically `end`).
     */
    onEvent(event) {
        const ended = event.end != null;
        switch (event.type) {
            case 'sensorAlarm':
                return this.onAlarm(String((0, types_1.metaValue)(event.metadata, 'alarmType') ?? ''), ended, event);
            case 'sensorSmokeFault':
            case 'sensorSmokeEndOfLife':
                this.smokeFaults[ended ? 'delete' : 'add'](event.type);
                break;
            case 'sensorCoFault':
                this.coFault = !ended;
                break;
            default:
                return;
        }
        this.platform.log.warn(`${this.name}: ${event.type}${ended ? ' cleared' : ''}`);
        this.refresh();
    }
    onAlarm(kind, ended, event) {
        const reset = this.platform.cfg.momentaryResetSeconds * 1000;
        kind = { smoke: 'smoke', co: 'CO', glassbreak: 'glassBreak' }[kind.toLowerCase()] ?? kind;
        if (kind === 'glassBreak') {
            if (ended) {
                return; // momentary: the reset timer clears it
            }
            this.glassBreak = true;
            clearTimeout(this.glassTimer);
            this.glassTimer = setTimeout(() => {
                this.glassBreak = false;
                this.refresh();
            }, reset);
        }
        else if (kind === 'smoke' || kind === 'CO') {
            return this.onDanger(kind, event.id, ended);
        }
        else {
            if (!OTHER_ALARMS.has(kind) && !ended) {
                this.platform.log.warn(`${this.name}: unknown alarm type "${kind.slice(0, 40).replace(/[^\w -]/g, '?')}" ignored. Please report it.`);
            }
            return;
        }
        this.platform.log.info(`${this.name}: ${kind}${ended ? ' ended' : ' detected'}`);
        this.refresh();
    }
}
exports.SensorAccessory = SensorAccessory;
/* ------------------------------------------------------------------------ */
/** Durations accepted by POST /v1/sirens/{id}/play, in seconds. */
const SIREN_DURATIONS = [5, 10, 20, 30];
/** Closest supported siren duration at or above `value` (30 s when invalid or too long). */
function sirenDuration(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) {
        return 30;
    }
    return SIREN_DURATIONS.find((d) => d >= n) ?? 30;
}
/**
 * SuperLink / PoE siren: a switch that plays (on) or stops (off) the siren. Stopping is refused
 * unless `sirenSwitchCanStop` is set, because a switch needs no authentication.
 * `sirenStatus.activatedAt` (epoch ms) and `sirenStatus.duration` (ms: 5000…30000) give the end of a timed run.
 */
class SirenAccessory extends DeviceAccessory {
    offTimer;
    constructor(platform, accessory, device) {
        super(platform, accessory, device);
        const { Service: S, Characteristic: C, HapStatusError } = platform.api.hap;
        const svc = this.ensure(S.Switch, () => this.name);
        this.reconcile();
        svc.getCharacteristic(C.On).onSet(async (value) => {
            if (!value && !platform.cfg.sirenSwitchCanStop) {
                // A switch is not a HomeKit secure accessory: no Face ID or unlock is needed (HomePod,
                // locked iPhone, Siri). Stop it by disarming, or in the Protect app.
                platform.log.warn(`${this.name}: stopping a siren from HomeKit is off (sirenSwitchCanStop). Disarm the alarm or use the Protect app.`);
                setTimeout(() => this.refresh(), 100);
                throw new HapStatusError(-70412 /* HAPStatus.NOT_ALLOWED_IN_CURRENT_STATE */);
            }
            try {
                if (value) {
                    await platform.client.playSiren(this.id, sirenDuration(platform.cfg.sirenDuration));
                }
                else {
                    await platform.client.stopSiren(this.id);
                }
            }
            catch (err) {
                platform.log.error(`${this.name}: ${err.message}`);
                throw new HapStatusError(-70402 /* HAPStatus.SERVICE_COMMUNICATION_FAILURE */);
            }
        });
        this.refresh();
    }
    /** Battery-powered (wireless) sirens also get a Battery service. */
    reconcile() {
        const S = this.platform.api.hap.Service;
        if (this.battery().present) {
            this.ensure(S.Battery, () => `${this.name} batterie`);
        }
        else {
            this.used.delete(`${S.Battery.UUID}/`);
        }
        this.prune();
    }
    refresh() {
        const { Service: S, Characteristic: C } = this.platform.api.hap;
        const st = this.device.sirenStatus;
        let on = !!st?.isActive;
        clearTimeout(this.offTimer);
        // The console doesn't push an update when a timed run finishes.
        if (on && st?.activatedAt && st.duration) {
            const left = st.activatedAt + st.duration - Date.now();
            if (left <= 0) {
                on = false;
            }
            else {
                this.offTimer = setTimeout(() => this.accessory.getService(S.Switch)?.updateCharacteristic(C.On, false), left + 500);
            }
        }
        this.accessory.getService(S.Switch)?.updateCharacteristic(C.On, on);
        this.refreshBattery();
    }
}
exports.SirenAccessory = SirenAccessory;
/* ------------------------------------------------------------------------ */
/** SuperLink relay: outputs as switches, inputs as contact sensors. */
class RelayAccessory extends DeviceAccessory {
    constructor(platform, accessory, device) {
        super(platform, accessory, device);
        const { Service: S, Characteristic: C, HapStatusError, HAPStatus } = platform.api.hap;
        // A partial update may leave the names out: keep the last known one.
        const label = (list, { id, name }, kind) => () => {
            name = this.device[list]?.find((x) => x.id === id)?.name || name;
            return name || `${this.name} ${kind} ${id}`;
        };
        for (const out of device.outputs ?? []) {
            const svc = this.ensure(S.Switch, label('outputs', out, 'sortie'), `out-${out.id}`);
            svc.getCharacteristic(C.On).onSet(async (value) => {
                if (!platform.cfg.relayOutputsControl) {
                    // A switch is not a HomeKit secure accessory: no Face ID or unlock is needed (HomePod,
                    // locked iPhone, Siri). A relay may drive a gate, a door strike or a siren.
                    platform.log.warn(`${this.name}: switching a relay output from HomeKit is off (relayOutputsControl). Use the Protect app.`);
                    setTimeout(() => this.refresh(), 100);
                    throw new HapStatusError(-70412 /* HAPStatus.NOT_ALLOWED_IN_CURRENT_STATE */);
                }
                try {
                    await platform.client.setRelayOutput(this.id, out.id, !!value);
                }
                catch (err) {
                    platform.log.error(`${this.name}: ${err.message}`);
                    throw new HapStatusError(-70402 /* HAPStatus.SERVICE_COMMUNICATION_FAILURE */);
                }
            });
        }
        for (const input of device.inputs ?? []) {
            this.ensure(S.ContactSensor, label('inputs', input, 'entrée'), `in-${input.id}`);
        }
        this.prune();
        this.refresh();
    }
    refresh() {
        const { Service: S, Characteristic: C } = this.platform.api.hap;
        for (const out of this.device.outputs ?? []) {
            this.accessory.getServiceById(S.Switch, `out-${out.id}`)?.updateCharacteristic(C.On, out.state === 'on');
        }
        for (const input of this.device.inputs ?? []) {
            const svc = this.accessory.getServiceById(S.ContactSensor, `in-${input.id}`);
            svc?.updateCharacteristic(C.ContactSensorState, input.state === 'on' ? C.ContactSensorState.CONTACT_NOT_DETECTED : C.ContactSensorState.CONTACT_DETECTED);
            svc?.updateCharacteristic(C.StatusActive, this.online);
        }
    }
}
exports.RelayAccessory = RelayAccessory;
/* ------------------------------------------------------------------------ */
/** Alarm Hub: each wired zone becomes a contact, motion or smoke sensor. */
class AlarmHubAccessory extends DeviceAccessory {
    constructor(platform, accessory, device) {
        super(platform, accessory, device);
        const S = platform.api.hap.Service;
        for (const [id, zone] of Object.entries(device.alarmHub?.input ?? {})) {
            if (zone.enable === 'off') {
                continue;
            }
            const label = () => this.device.alarmHub?.input?.[id]?.name || `Zone ${id}`;
            switch (zone.inputType) {
                case 'MOTION':
                case 'GLASS_BREAK':
                    this.ensure(S.MotionSensor, label, `zone-${id}`);
                    break;
                case 'SMOKE':
                    this.ensure(S.SmokeSensor, label, `zone-${id}`);
                    break;
                default:
                    this.ensure(S.ContactSensor, label, `zone-${id}`);
            }
        }
        this.prune();
        this.refresh();
    }
    get tampered() {
        const cover = this.device.alarmHub?.cover?.status;
        return cover === 'open';
    }
    refresh() {
        const { Service: S, Characteristic: C } = this.platform.api.hap;
        const tampered = this.tampered ? C.StatusTampered.TAMPERED : C.StatusTampered.NOT_TAMPERED;
        for (const [id, zone] of Object.entries(this.device.alarmHub?.input ?? {})) {
            const alarm = zone.status === 'alarm';
            const fault = zone.status === 'fault' || zone.status === 'short' || zone.status === 'cut';
            const sub = `zone-${id}`;
            const contact = this.accessory.getServiceById(S.ContactSensor, sub);
            const motion = this.accessory.getServiceById(S.MotionSensor, sub);
            const smoke = this.accessory.getServiceById(S.SmokeSensor, sub);
            contact?.updateCharacteristic(C.ContactSensorState, alarm ? C.ContactSensorState.CONTACT_NOT_DETECTED : C.ContactSensorState.CONTACT_DETECTED);
            motion?.updateCharacteristic(C.MotionDetected, alarm);
            smoke?.updateCharacteristic(C.SmokeDetected, alarm ? C.SmokeDetected.SMOKE_DETECTED : C.SmokeDetected.SMOKE_NOT_DETECTED);
            for (const svc of [contact, motion, smoke]) {
                svc?.updateCharacteristic(C.StatusTampered, tampered);
                svc?.updateCharacteristic(C.StatusFault, fault ? C.StatusFault.GENERAL_FAULT : C.StatusFault.NO_FAULT);
                svc?.updateCharacteristic(C.StatusActive, this.online);
            }
        }
    }
}
exports.AlarmHubAccessory = AlarmHubAccessory;
/* ------------------------------------------------------------------------ */
function firmware(v) {
    const m = /\d+(\.\d+){0,2}/.exec(v ?? '');
    return m ? m[0] : '0.0.0';
}
/** Show `version` as the firmware of an accessory, and keep it in the accessory cache for restoreFirmware(). */
function setFirmware(api, accessory, version) {
    applyFirmware(api, accessory, version);
    if (accessory.context.firmware !== version) {
        accessory.context.firmware = version;
        api.updatePlatformAccessories([accessory]);
    }
}
/**
 * Homebridge resets the firmware of cached accessories to "0" at startup, and an iPhone that reconnects
 * before the console has answered would keep that "0": put the last known version back at once.
 */
function restoreFirmware(api, accessory) {
    if (typeof accessory.context.firmware === 'string') {
        applyFirmware(api, accessory, accessory.context.firmware);
    }
}
function applyFirmware(api, accessory, version) {
    const { Service: S, Characteristic: C } = api.hap;
    const char = accessory.getService(S.AccessoryInformation).getCharacteristic(C.FirmwareRevision);
    char.updateValue(version);
    // Apple Home only reads the firmware again when the bridge configuration number rises. HAP-NodeJS ignores
    // this value when it computes that number, but not the description, so the version goes there too.
    const description = `Firmware Revision ${version}`;
    if (char.props?.description !== description) {
        char.setProps({ description });
    }
}
/** Rename an accessory. Apple Home may still keep the name it stored when the accessory was added. */
function renameAccessory(api, accessory, name) {
    const { Service: S, Characteristic: C } = api.hap;
    accessory.displayName = name;
    accessory.updateDisplayName?.(name); // Homebridge 1.x may not have it
    const char = accessory.getService(S.AccessoryInformation).getCharacteristic(C.Name);
    char.updateValue(name);
    // Like the firmware above: a new description raises the configuration number, so Home reads the name again.
    char.setProps({ description: hapString(`Name ${name}`) });
}
/** What HAP-NodeJS keeps of a string: 64 characters at most, without half an emoji at the end. */
function hapString(text) {
    return text.slice(0, 64).replace(/[\ud800-\udbff]$/, '');
}
/** "70:a7:41:12:34:56" → "70A741123456", the form UniFi uses as a serial number; undefined if not a MAC. */
function serialFromMac(mac) {
    const hex = String(mac ?? '').replace(/[:\-.\s]/g, '').toUpperCase();
    return /^[0-9A-F]{12}$/.test(hex) ? hex : undefined;
}
function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}
/** Keys that would change an object's prototype instead of adding a property. */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
/** Merge a websocket partial update into the cached device (arrays replace, objects merge). */
function deepMerge(base, patch) {
    if (!isPlainObject(base) || !isPlainObject(patch)) {
        return (patch === undefined ? base : patch);
    }
    const out = { ...base };
    for (const [k, v] of Object.entries(patch)) {
        if (UNSAFE_KEYS.has(k)) {
            continue;
        }
        out[k] = isPlainObject(v) && isPlainObject(out[k]) ? deepMerge(out[k], v) : v;
    }
    return out;
}
