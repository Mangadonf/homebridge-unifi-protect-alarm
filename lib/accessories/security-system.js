"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SecuritySystemAccessory = void 0;
const alarm_controller_1 = require("../alarm-controller");
const devices_1 = require("./devices");
/**
 * The HomeKit "Security System": Home / Away / Night / Off, "Arming…" during
 * the exit delay, "Triggered" on breach, native Home notifications and
 * automations, "No Response" until the state has been read once, StatusFault when the console is unreachable and StatusTampered
 * when any SuperLink device reports tampering.
 */
class SecuritySystemAccessory {
    platform;
    accessory;
    controller;
    service;
    tampered = false;
    /** offlineDeviceFault: at least one exposed device is offline. */
    deviceFault = false;
    /** HomeKit was told "No Response" because the alarm state is not known yet. */
    refusedRead = false;
    constructor(platform, accessory, controller) {
        this.platform = platform;
        this.accessory = accessory;
        this.controller = controller;
        const { Service: S, Characteristic: C } = platform.api.hap;
        accessory
            .getService(S.AccessoryInformation)
            .setCharacteristic(C.Manufacturer, 'Ubiquiti')
            .setCharacteristic(C.Model, 'UniFi Protect Alarm Manager')
            .setCharacteristic(C.SerialNumber, platform.config.host);
        this.setConsoleInfo(platform.consoleInfo);
        this.service = accessory.getService(S.SecuritySystem) ?? accessory.addService(S.SecuritySystem, accessory.displayName);
        this.service.setCharacteristic(C.Name, accessory.displayName);
        if (!this.service.testCharacteristic(C.SecuritySystemAlarmType)) {
            this.service.addCharacteristic(C.SecuritySystemAlarmType);
        }
        if (!this.service.testCharacteristic(C.StatusFault)) {
            this.service.addCharacteristic(C.StatusFault);
        }
        if (!this.service.testCharacteristic(C.StatusTampered)) {
            this.service.addCharacteristic(C.StatusTampered);
        }
        this.service.getCharacteristic(C.SecuritySystemCurrentState).onGet(() => this.read('current'));
        this.service
            .getCharacteristic(C.SecuritySystemTargetState)
            .onGet(() => this.read('target'))
            .onSet((value) => this.setTarget(value));
        controller.on('state', (s) => this.push(s));
        controller.on('validTargets', (v) => this.applyValidTargets(v));
        if (controller.state.known) {
            this.applyValidTargets(controller.validTargets);
            this.push(controller.state);
        }
        else {
            // Keep the modes restored from the cache: Home automations depend on them.
            this.service.updateCharacteristic(C.StatusFault, C.StatusFault.GENERAL_FAULT);
        }
    }
    /** Never answer with a guess: an armed system must not show as "Off" because the console is unreachable. */
    read(field) {
        const { state } = this.controller;
        if (!state.known) {
            this.refusedRead = true;
            throw new this.platform.api.hap.HapStatusError(-70402 /* HAPStatus.SERVICE_COMMUNICATION_FAILURE */);
        }
        return state[field];
    }
    /**
     * Accessory Information from the console: serial number = the NVR's MAC (the form UniFi uses as
     * a serial), firmware = the UniFi Protect version. Falls back to the host when the MAC is unknown,
     * and leaves the firmware as it was when the version is unknown.
     */
    setConsoleInfo(info = {}) {
        const { Service: S, Characteristic: C } = this.platform.api.hap;
        const svc = this.accessory.getService(S.AccessoryInformation);
        svc.updateCharacteristic(C.SerialNumber, (0, devices_1.serialFromMac)(info?.mac) ?? this.platform.config.host);
        if (info?.version) {
            (0, devices_1.setFirmware)(this.platform.api, this.accessory, (0, devices_1.firmware)(info.version));
        }
    }
    applyValidTargets(values) {
        const C = this.platform.api.hap.Characteristic;
        this.service.getCharacteristic(C.SecuritySystemTargetState).setProps({ validValues: values });
        this.platform.log.info(`Security system modes: ${values.map((v) => ['Home', 'Away', 'Night', 'Off'][v]).join(', ')}`);
    }
    async setTarget(value) {
        const { HapStatusError, HAPStatus } = this.platform.api.hap;
        try {
            await this.controller.setTarget(value);
        }
        catch (err) {
            this.platform.log.error(`Could not change alarm state: ${err.message}`);
            this.controller.clearPending();
            // Snap the tile back to reality.
            setTimeout(() => this.push(this.controller.state, true), 100);
            throw new HapStatusError(-70402 /* HAPStatus.SERVICE_COMMUNICATION_FAILURE */);
        }
    }
    setTampered(value) {
        if (value === this.tampered) {
            return;
        }
        this.tampered = value;
        const C = this.platform.api.hap.Characteristic;
        this.service.updateCharacteristic(C.StatusTampered, value ? C.StatusTampered.TAMPERED : C.StatusTampered.NOT_TAMPERED);
    }
    /** Shows a fault on the security system while a device is offline (offlineDeviceFault). */
    setDeviceFault(value) {
        if (value === this.deviceFault) {
            return;
        }
        this.deviceFault = value;
        const C = this.platform.api.hap.Characteristic;
        const fault = value || this.controller.state.fault;
        this.service.updateCharacteristic(C.StatusFault, fault ? C.StatusFault.GENERAL_FAULT : C.StatusFault.NO_FAULT);
    }
    push(s, force = false) {
        if (!s.known) {
            return;
        }
        const C = this.platform.api.hap.Characteristic;
        const names = ['Home', 'Away', 'Night', 'Off', 'TRIGGERED'];
        if (!force) {
            this.platform.log.info(`Alarm: ${names[s.current]}${s.target !== s.current && s.current !== alarm_controller_1.HK.TRIGGERED ? ` → ${names[s.target]} (arming)` : ''}${s.profileTitle ? ` [${s.profileTitle}]` : ''}`);
        }
        if (this.refusedRead) {
            // updateCharacteristic only notifies Home when the value differs from the cached one, which
            // would leave "No Response" on an open Home app.
            this.refusedRead = false;
            this.service.getCharacteristic(C.SecuritySystemTargetState).sendEventNotification(s.target);
            this.service.getCharacteristic(C.SecuritySystemCurrentState).sendEventNotification(s.current);
        }
        else {
            this.service.updateCharacteristic(C.SecuritySystemTargetState, s.target);
            this.service.updateCharacteristic(C.SecuritySystemCurrentState, s.current);
        }
        this.service.updateCharacteristic(C.SecuritySystemAlarmType, s.triggered ? 1 : 0);
        this.service.updateCharacteristic(C.StatusFault, s.fault || this.deviceFault ? C.StatusFault.GENERAL_FAULT : C.StatusFault.NO_FAULT);
    }
}
exports.SecuritySystemAccessory = SecuritySystemAccessory;
