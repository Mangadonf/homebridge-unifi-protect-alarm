"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FobAccessory = exports.AlarmHubAccessory = exports.RelayAccessory = exports.SirenAccessory = exports.SensorAccessory = exports.DeviceAccessory = void 0;
exports.deepMerge = deepMerge;
exports.sirenDuration = sirenDuration;
exports.firmware = firmware;
exports.setFirmware = setFirmware;
exports.restoreFirmware = restoreFirmware;
exports.serialFromMac = serialFromMac;
const types_1 = require("../protect/types");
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
    smoke = false;
    co = false;
    smokeFault = false;
    coFault = false;
    glassBreak = false;
    glassTimer;
    alarmTimers = new Map();
    capsKey = '';
    constructor(platform, accessory, device) {
        super(platform, accessory, device);
        this.reconcile();
        this.refresh();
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
            fault(smoke, this.smokeFault);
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
                return this.onAlarm(String((0, types_1.metaValue)(event.metadata, 'alarmType') ?? ''), ended);
            case 'sensorSmokeFault':
            case 'sensorSmokeEndOfLife':
                this.smokeFault = !ended;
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
    onAlarm(kind, ended) {
        const reset = this.platform.cfg.momentaryResetSeconds * 1000;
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
            const on = !ended;
            const set = (v) => {
                if (kind === 'smoke') {
                    this.smoke = v;
                }
                else {
                    this.co = v;
                }
            };
            set(on);
            // Safety net if the "end" update never arrives.
            clearTimeout(this.alarmTimers.get(kind));
            this.alarmTimers.delete(kind);
            if (on) {
                this.alarmTimers.set(kind, setTimeout(() => {
                    this.alarmTimers.delete(kind);
                    set(false);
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
/** Names of the key fob buttons; other buttons show their API name. */
const BUTTON_LABELS = new Map([['arm', 'Arm'], ['disarm', 'Disarm'], ['night', 'Night'], ['panic', 'Panic'], ['left', 'Left'], ['right', 'Right']]);
/**
 * Action Button (USL-Button, one button) and key fob: each button is a HomeKit programmable switch,
 * which only starts automations. What the button does in Protect is unchanged.
 *
 * The API lists the buttons in `featureFlags.buttons` and sends a `sensorButtonPressed` event for each
 * press, with the button in `metadata.button`. `metadata.buttonPressType` (press, doublePress, longPress)
 * comes from the private API: the public one may leave it out, and the press then counts as a single one.
 */
class FobAccessory extends DeviceAccessory {
    lastEventId;
    buttonsKey = '';
    constructor(platform, accessory, device) {
        super(platform, accessory, device);
        this.reconcile();
        this.refresh();
    }
    /** A fob sleeps between two presses and may leave home: its connection state is not a fault. */
    get online() {
        return true;
    }
    buttons() {
        const list = this.device.featureFlags?.buttons;
        const ids = Array.isArray(list) ? [...new Set(list.filter((b) => typeof b === 'string' && b))] : [];
        return ids.length ? ids : ['main'];
    }
    reconcile() {
        const buttons = this.buttons();
        const battery = this.battery().present;
        const key = JSON.stringify([buttons, battery]);
        if (key === this.buttonsKey) {
            return;
        }
        this.buttonsKey = key;
        const { Service: S, Characteristic: C } = this.platform.api.hap;
        const several = buttons.length > 1;
        this.used.clear();
        // HomeKit shows a remote with several buttons as numbered buttons under one label service.
        const group = several ? this.ensure(S.ServiceLabel, () => this.name) : undefined;
        group?.updateCharacteristic(C.ServiceLabelNamespace, C.ServiceLabelNamespace.ARABIC_NUMERALS);
        buttons.forEach((id, i) => {
            const svc = this.ensure(S.StatelessProgrammableSwitch, () => (several ? (BUTTON_LABELS.get(id) ?? id) : this.name), `button-${id}`);
            if (several) {
                svc.updateCharacteristic(C.ServiceLabelIndex, i + 1);
                group.addLinkedService(svc);
            }
        });
        if (battery) {
            this.ensure(S.Battery, () => `${this.name} batterie`);
        }
        this.prune();
    }
    refresh() {
        this.refreshBattery();
    }
    onEvent(event) {
        // The same press may come again in an "update" frame, when the event ends.
        if (event.type !== 'sensorButtonPressed' || event.id === this.lastEventId) {
            return;
        }
        this.lastEventId = event.id;
        const { Service: S, Characteristic: C } = this.platform.api.hap;
        const E = C.ProgrammableSwitchEvent;
        const buttons = this.buttons();
        const pressed = String((0, types_1.metaValue)(event.metadata, 'button') ?? '');
        // With a single button there is no doubt, whatever name the console gives it.
        const id = buttons.length === 1 ? buttons[0] : pressed;
        const svc = this.accessory.getServiceById(S.StatelessProgrammableSwitch, `button-${id}`);
        const type = String((0, types_1.metaValue)(event.metadata, 'buttonPressType') ?? 'press');
        const value = new Map([['press', E.SINGLE_PRESS], ['doublePress', E.DOUBLE_PRESS], ['longPress', E.LONG_PRESS]]).get(type);
        if (!svc || value === undefined) {
            this.platform.log.debug(`${this.name}: unknown button or press, ignored (${JSON.stringify([pressed, type])})`);
            return;
        }
        this.platform.log.debug(`${this.name}: ${id} ${type}`);
        svc.getCharacteristic(C.ProgrammableSwitchEvent).sendEventNotification(value);
    }
}
exports.FobAccessory = FobAccessory;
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
