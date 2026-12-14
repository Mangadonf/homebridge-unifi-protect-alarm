"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ProfileSwitchesAccessory = exports.SirenTestAccessory = exports.PanicAccessory = void 0;
const devices_1 = require("./devices");
/** Delay before a momentary switch turns itself off again. */
const MOMENTARY_MS = 1_000;
/** POST /v1/sirens/{id}/test-sound always plays for 5 s. */
const TEST_SOUND_MS = 5_000;
function setInfo(platform, accessory, model) {
    const { Service: S, Characteristic: C } = platform.api.hap;
    accessory
        .getService(S.AccessoryInformation)
        .setCharacteristic(C.Manufacturer, 'Ubiquiti')
        .setCharacteristic(C.Model, model)
        .setCharacteristic(C.SerialNumber, `${platform.config.host}-${model.replace(/\W+/g, '-').toLowerCase()}`);
}
function commError(platform, label, err) {
    const { HapStatusError } = platform.api.hap;
    platform.log.error(`${label}: ${err.message}`);
    return new HapStatusError(-70402 /* HAPStatus.SERVICE_COMMUNICATION_FAILURE */);
}
/**
 * Panic button (`panicSwitch`, off by default): a HomeKit switch that raises the alarm, for
 * automations ("if the front door opens while away…") or a Siri shortcut.
 *  - With `panicWebhookId`: fires that Alarm Manager "Webhook" trigger, so Protect runs the
 *    actions configured on that alarm (sirens, lights, notifications, recordings). Momentary.
 *  - Without: plays every siren for `sirenDuration` seconds. The switch stays on while they play;
 *    turning it off stops them.
 */
class PanicAccessory {
    platform;
    accessory;
    service;
    timer;
    constructor(platform, accessory) {
        this.platform = platform;
        this.accessory = accessory;
        const { Service: S, Characteristic: C } = platform.api.hap;
        setInfo(platform, accessory, 'Panic button');
        this.service = accessory.getService(S.Switch) ?? accessory.addService(S.Switch, accessory.displayName);
        this.service.getCharacteristic(C.On).onGet(() => !!this.timer).onSet((value) => this.set(!!value));
        this.service.updateCharacteristic(C.On, false);
    }
    get webhookId() {
        return String(this.platform.config.panicWebhookId ?? '').trim();
    }
    async set(on) {
        const { client, log } = this.platform;
        const sirens = [...this.platform.sirenIds];
        try {
            if (!on) {
                if (this.timer && !this.webhookId) {
                    log.info('Panic: stopping the sirens');
                    await Promise.all(sirens.map((id) => client.stopSiren(id)));
                }
                this.off();
                return;
            }
            if (this.webhookId) {
                log.warn('Panic button pressed: firing the Alarm Manager webhook');
                await client.alarmWebhook(this.webhookId);
                this.later(MOMENTARY_MS);
                return;
            }
            if (!sirens.length) {
                throw new Error('no siren on the console and no "panicWebhookId" set');
            }
            const duration = (0, devices_1.sirenDuration)(this.platform.config.sirenDuration);
            log.warn(`Panic button pressed: playing ${sirens.length} siren(s) for ${duration} s`);
            await Promise.all(sirens.map((id) => client.playSiren(id, duration)));
            this.later(duration * 1000);
        }
        catch (err) {
            this.later(MOMENTARY_MS);
            throw commError(this.platform, 'Panic', err);
        }
    }
    later(ms) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.off(), ms);
    }
    off() {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.service.updateCharacteristic(this.platform.api.hap.Characteristic.On, false);
    }
}
exports.PanicAccessory = PanicAccessory;
/**
 * Siren test (`sirenTestSwitch`, off by default): a switch that plays the 5-second test sound
 * of every siren (`POST /v1/sirens/{id}/test-sound`), then turns itself off.
 */
class SirenTestAccessory {
    platform;
    accessory;
    service;
    timer;
    constructor(platform, accessory) {
        this.platform = platform;
        this.accessory = accessory;
        const { Service: S, Characteristic: C } = platform.api.hap;
        setInfo(platform, accessory, 'Siren test');
        this.service = accessory.getService(S.Switch) ?? accessory.addService(S.Switch, accessory.displayName);
        this.service.getCharacteristic(C.On).onGet(() => !!this.timer).onSet((value) => this.set(!!value));
        this.service.updateCharacteristic(C.On, false);
    }
    async set(on) {
        const { client, log } = this.platform;
        if (!on) {
            this.off();
            return;
        }
        const sirens = [...this.platform.sirenIds];
        try {
            if (!sirens.length) {
                throw new Error('no siren on the console');
            }
            log.info(`Siren test: ${sirens.length} siren(s), 5 s`);
            await Promise.all(sirens.map((id) => client.testSiren(id)));
            this.later(TEST_SOUND_MS);
        }
        catch (err) {
            this.later(MOMENTARY_MS);
            throw commError(this.platform, 'Siren test', err);
        }
    }
    later(ms) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.off(), ms);
    }
    off() {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.service.updateCharacteristic(this.platform.api.hap.Characteristic.On, false);
    }
}
exports.SirenTestAccessory = SirenTestAccessory;
/**
 * Profile switches (`profileSwitches`, off by default): one switch per Protect arm profile,
 * on = armed (or arming / in alarm), off = disarmed. Reaches profiles beyond Home / Away / Night.
 * Switching one on does not disarm the others: Protect decides, as in its own app.
 */
class ProfileSwitchesAccessory {
    platform;
    accessory;
    controller;
    idsKey = '';
    constructor(platform, accessory, controller) {
        this.platform = platform;
        this.accessory = accessory;
        this.controller = controller;
        setInfo(platform, accessory, 'Arm profiles');
        controller.on('profiles', (list) => this.sync(list));
        this.sync(controller.allProfiles);
    }
    sync(list) {
        const { Service: S, Characteristic: C } = this.platform.api.hap;
        const key = JSON.stringify(list.map((p) => [p.id, p.title]));
        if (key !== this.idsKey) {
            this.idsKey = key;
            const wanted = new Set(list.map((p) => `profile-${p.id}`));
            for (const svc of [...this.accessory.services]) {
                if (svc.UUID === S.Switch.UUID && !wanted.has(svc.subtype)) {
                    this.accessory.removeService(svc);
                }
            }
            for (const p of list) {
                const sub = `profile-${p.id}`;
                let svc = this.accessory.getServiceById(S.Switch, sub);
                if (!svc) {
                    svc = this.accessory.addService(S.Switch, p.title, sub);
                    if (!svc.testCharacteristic(C.ConfiguredName)) {
                        svc.addOptionalCharacteristic(C.ConfiguredName);
                    }
                    svc.setCharacteristic(C.ConfiguredName, p.title);
                }
                // Also for services restored from the cache, which come without handlers.
                svc.getCharacteristic(C.On).onSet((value) => this.set(p.id, !!value));
                svc.setCharacteristic(C.Name, p.title);
            }
        }
        for (const p of list) {
            this.accessory.getServiceById(S.Switch, `profile-${p.id}`)?.updateCharacteristic(C.On, this.controller.isActive(p));
        }
    }
    async set(id, on) {
        try {
            await (on ? this.controller.armProfile(id) : this.controller.disarmProfile(id));
        }
        catch (err) {
            // Snap the switch back to reality.
            setTimeout(() => this.sync(this.controller.allProfiles), 100);
            throw commError(this.platform, 'Profile switch', err);
        }
    }
}
exports.ProfileSwitchesAccessory = ProfileSwitchesAccessory;
