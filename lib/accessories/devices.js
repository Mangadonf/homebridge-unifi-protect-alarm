"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AlarmHubAccessory = exports.RelayAccessory = exports.SirenAccessory = exports.SensorAccessory = exports.DeviceAccessory = void 0;
exports.deepMerge = deepMerge;
const types_1 = require("../protect/types");
/** Shared plumbing for every Protect device exposed to HomeKit. */
class DeviceAccessory {
    platform;
    accessory;
    used = new Set();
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
            .setCharacteristic(C.SerialNumber, device.mac || device.id)
            .setCharacteristic(C.FirmwareRevision, firmware(device.firmwareVersion));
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
    ensure(type, name, subtype) {
        const key = `${type.UUID}/${subtype ?? ''}`;
        this.used.add(key);
        const existing = subtype ? this.accessory.getServiceById(type, subtype) : this.accessory.services.find((x) => x.UUID === type.UUID && !x.subtype);
        if (existing) {
            return existing;
        }
        const svc = this.accessory.addService(type, name, subtype ?? '');
        const C = this.platform.api.hap.Characteristic;
        if (!svc.testCharacteristic(C.ConfiguredName)) {
            svc.addOptionalCharacteristic(C.ConfiguredName);
        }
        svc.setCharacteristic(C.ConfiguredName, name);
        return svc;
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
        this.refresh();
    }
    onEvent(_event) {
        // optional
    }
}
exports.DeviceAccessory = DeviceAccessory;
/* ------------------------------------------------------------------------ */
/** SuperLink / BLE sensors: Entry, Motion, Glass Break, Environmental, Smoke & CO. */
class SensorAccessory extends DeviceAccessory {
    smoke = false;
    co = false;
    glassBreak = false;
    glassTimer;
    alarmTimers = new Map();
    constructor(platform, accessory, device) {
        super(platform, accessory, device);
        this.build();
        this.prune();
        this.refresh();
    }
    has(flag) {
        const ff = this.device.featureFlags ?? {};
        return !!ff[flag];
    }
    caps() {
        const d = this.device;
        const env = this.platform.cfg.exposeEnvironment;
        const isLeakMount = d.mountType === 'leak';
        return {
            contact: !isLeakMount && (this.has('open') || ['door', 'window', 'garage'].includes(d.mountType ?? '') || (d.isOpened !== undefined && d.isOpened !== null)),
            motion: this.has('motion') || d.motionSettings?.isEnabled === true,
            leak: this.has('water_leak') || this.has('waterLeak') || isLeakMount || !!d.leakSettings?.isInternalEnabled || !!d.leakSettings?.isExternalEnabled,
            smoke: this.has('smoke'),
            glassBreak: d.glassBreakSettings?.isEnabled === true,
            temperature: env && (this.has('temperature') || d.stats?.temperature?.value != null),
            humidity: env && (this.has('humidity') || d.stats?.humidity?.value != null),
            light: env && (this.has('light') || d.stats?.light?.value != null),
            battery: d.batteryStatus?.percentage != null || d.wirelessConnectionState?.batteryStatus?.percentage != null,
        };
    }
    build() {
        const S = this.platform.api.hap.Service;
        const c = this.caps();
        const n = this.name;
        if (c.contact) {
            this.ensure(S.ContactSensor, n);
        }
        if (c.motion) {
            this.ensure(S.MotionSensor, `${n} mouvement`, 'motion');
        }
        if (c.glassBreak) {
            this.ensure(S.MotionSensor, `${n} bris de vitre`, 'glass');
        }
        if (c.leak) {
            this.ensure(S.LeakSensor, `${n} fuite`);
        }
        if (c.smoke) {
            this.ensure(S.SmokeSensor, `${n} fumée`);
            this.ensure(S.CarbonMonoxideSensor, `${n} CO`);
        }
        if (c.temperature) {
            this.ensure(S.TemperatureSensor, `${n} température`);
        }
        if (c.humidity) {
            this.ensure(S.HumiditySensor, `${n} humidité`);
        }
        if (c.light) {
            this.ensure(S.LightSensor, `${n} luminosité`);
        }
        if (c.battery) {
            this.ensure(S.Battery, `${n} batterie`);
        }
    }
    get tampered() {
        return this.device.tamperingDetectedAt != null;
    }
    refresh() {
        const { Service: S, Characteristic: C } = this.platform.api.hap;
        const d = this.device;
        const a = this.accessory;
        const active = this.online;
        const tampered = this.tampered ? C.StatusTampered.TAMPERED : C.StatusTampered.NOT_TAMPERED;
        const low = (d.batteryStatus?.isLow ?? d.wirelessConnectionState?.batteryStatus?.isLow)
            ? C.StatusLowBattery.BATTERY_LEVEL_LOW
            : C.StatusLowBattery.BATTERY_LEVEL_NORMAL;
        const common = (svc) => {
            svc?.updateCharacteristic(C.StatusActive, active);
            svc?.updateCharacteristic(C.StatusTampered, tampered);
            svc?.updateCharacteristic(C.StatusLowBattery, low);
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
        }
        const co = a.getService(S.CarbonMonoxideSensor);
        if (co) {
            co.updateCharacteristic(C.CarbonMonoxideDetected, this.co ? C.CarbonMonoxideDetected.CO_LEVELS_ABNORMAL : C.CarbonMonoxideDetected.CO_LEVELS_NORMAL);
            common(co);
        }
        const temp = a.getService(S.TemperatureSensor);
        if (temp && d.stats?.temperature?.value != null) {
            temp.updateCharacteristic(C.CurrentTemperature, d.stats.temperature.value);
            temp.updateCharacteristic(C.StatusActive, active);
        }
        const hum = a.getService(S.HumiditySensor);
        if (hum && d.stats?.humidity?.value != null) {
            hum.updateCharacteristic(C.CurrentRelativeHumidity, Math.max(0, Math.min(100, d.stats.humidity.value)));
            hum.updateCharacteristic(C.StatusActive, active);
        }
        const light = a.getService(S.LightSensor);
        if (light && d.stats?.light?.value != null) {
            light.updateCharacteristic(C.CurrentAmbientLightLevel, Math.max(0.0001, Math.min(100000, d.stats.light.value)));
            light.updateCharacteristic(C.StatusActive, active);
        }
        const battery = a.getService(S.Battery);
        if (battery) {
            const pct = d.batteryStatus?.percentage ?? d.wirelessConnectionState?.batteryStatus?.percentage;
            if (pct != null) {
                battery.updateCharacteristic(C.BatteryLevel, Math.max(0, Math.min(100, pct)));
            }
            battery.updateCharacteristic(C.StatusLowBattery, low);
            battery.updateCharacteristic(C.ChargingState, C.ChargingState.NOT_CHARGEABLE);
        }
    }
    onEvent(event) {
        if (event.type !== 'sensorAlarm') {
            return;
        }
        const kind = String((0, types_1.metaValue)(event.metadata, 'alarmType') ?? '');
        const ended = event.end != null;
        const reset = this.platform.cfg.momentaryResetSeconds * 1000;
        if (kind === 'glassBreak') {
            this.glassBreak = true;
            clearTimeout(this.glassTimer);
            this.glassTimer = setTimeout(() => {
                this.glassBreak = false;
                this.refresh();
            }, reset);
        }
        else if (kind === 'smoke' || kind === 'CO') {
            const on = !ended;
            if (kind === 'smoke') {
                this.smoke = on;
            }
            else {
                this.co = on;
            }
            // Safety net if the "end" update never arrives.
            clearTimeout(this.alarmTimers.get(kind));
            if (on) {
                this.alarmTimers.set(kind, setTimeout(() => {
                    if (kind === 'smoke') {
                        this.smoke = false;
                    }
                    else {
                        this.co = false;
                    }
                    this.refresh();
                }, 15 * 60_000));
            }
        }
        else {
            return;
        }
        this.platform.log.info(`${this.name}: ${kind}${ended ? ' ended' : ' detected'}`);
        this.refresh();
    }
}
exports.SensorAccessory = SensorAccessory;
/* ------------------------------------------------------------------------ */
/** SuperLink / PoE siren: a switch that plays (on) or stops (off) the siren. */
class SirenAccessory extends DeviceAccessory {
    constructor(platform, accessory, device) {
        super(platform, accessory, device);
        const { Service: S, Characteristic: C, HapStatusError, HAPStatus } = platform.api.hap;
        const svc = this.ensure(S.Switch, this.name);
        this.prune();
        svc.getCharacteristic(C.On).onSet(async (value) => {
            try {
                if (value) {
                    await platform.client.playSiren(this.id, platform.cfg.sirenDuration);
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
    offTimer;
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
    }
}
exports.SirenAccessory = SirenAccessory;
/* ------------------------------------------------------------------------ */
/** SuperLink relay: outputs as switches, inputs as contact sensors. */
class RelayAccessory extends DeviceAccessory {
    constructor(platform, accessory, device) {
        super(platform, accessory, device);
        const { Service: S, Characteristic: C, HapStatusError, HAPStatus } = platform.api.hap;
        for (const out of device.outputs ?? []) {
            const svc = this.ensure(S.Switch, out.name || `${this.name} sortie ${out.id}`, `out-${out.id}`);
            svc.getCharacteristic(C.On).onSet(async (value) => {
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
            this.ensure(S.ContactSensor, input.name || `${this.name} entrée ${input.id}`, `in-${input.id}`);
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
            const name = zone.name || `Zone ${id}`;
            switch (zone.inputType) {
                case 'MOTION':
                case 'GLASS_BREAK':
                    this.ensure(S.MotionSensor, name, `zone-${id}`);
                    break;
                case 'SMOKE':
                    this.ensure(S.SmokeSensor, name, `zone-${id}`);
                    break;
                default:
                    this.ensure(S.ContactSensor, name, `zone-${id}`);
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
function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}
/** Merge a websocket partial update into the cached device (arrays replace, objects merge). */
function deepMerge(base, patch) {
    if (!isPlainObject(base) || !isPlainObject(patch)) {
        return (patch === undefined ? base : patch);
    }
    const out = { ...base };
    for (const [k, v] of Object.entries(patch)) {
        out[k] = isPlainObject(v) && isPlainObject(out[k]) ? deepMerge(out[k], v) : v;
    }
    return out;
}
