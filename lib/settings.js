"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULTS = exports.PLUGIN_NAME = exports.PLATFORM_NAME = void 0;
exports.PLATFORM_NAME = 'UniFiProtectAlarm';
exports.PLUGIN_NAME = 'homebridge-unifi-protect-alarm';
exports.DEFAULTS = {
    alarmBackend: 'public',
    unmappedProfileMode: 'away',
    triggerOnEntryDelay: false,
    securitySystemName: 'Alarm',
    exposeSensors: true,
    exposeSirens: true,
    exposeButtons: true,
    exposeRelays: true,
    relayOutputsControl: false,
    exposeAlarmHubZones: true,
    exposeEnvironment: true,
    momentaryResetSeconds: 30,
    sirenDuration: 30,
    sirenSwitchCanStop: false,
    refreshInterval: 300,
    deviceHealth: true,
    offlineDeviceFault: false,
    profileSwitches: false,
    profileSwitchesDisarm: false,
    panicSwitch: false,
    panicWebhookId: '',
    sirenTestSwitch: false,
};
