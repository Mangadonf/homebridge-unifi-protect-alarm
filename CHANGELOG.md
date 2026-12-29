# Changelog

## 0.7.0 (2026-12-29)
Smoke and CO alarms, following the official Protect 7.4 API description. Not yet tested with a real detector:
- An alarm now shows in Home until Protect says that it is over. Before, it went back to normal after 15 minutes, even when the smoke was still there.
- The state of the sensor (`alarmTriggeredAt`) also ends the alarm, in case the end event was lost. After a cut of the connection, an alarm that the sensor never reported clears after an hour.
- When two alarms overlap on the same detector, Home shows the alarm until both are over.
- An alarm that starts while the connection is cut is now shown as smoke once the sensor reports it.
- An alarm that is going on when Homebridge starts is now shown, as smoke if it began while Homebridge was stopped.
- The end of a detector fault no longer hides its end of life, and the other way round. An unknown alarm type is written to the log.
- An alarm that is already over when the plugin hears of it now shows for a moment (`momentaryResetSeconds`). Before, it was not shown at all.

README: the **Certified by Homebridge** badge now comes first.

README and Support tab: leak detection with the Environmental sensor is now validated on real hardware.

## 0.6.13 (2026-12-29)
A wrong setting no longer stops Homebridge (found in the Homebridge plugin review):
- `host`: a typing mistake such as `192.168.1.300`, or a port above 65535, made Homebridge stop at every start. The plugin now reports it in the log and stays disabled until the setting is corrected.
- `apiKey`: the same happened with a line break or a character that cannot be sent, for example after a bad copy and paste.
- A connection that cannot be opened, or an unexpected message from the console, is now logged instead of stopping Homebridge.
- `refreshInterval` is limited to 86400 s (one day) and `momentaryResetSeconds` to 3600 s. A much larger value made the timer run without a pause.

## 0.6.12 (2026-12-29)
Incomplete answers from the console, for example while it restarts:
- An accessory is no longer removed because its device is missing from one device list. It is kept, shown as offline, and removed once the device has been missing for an hour. Before, one valid but incomplete list removed accessories, with their rooms and automations. A device removed in Protect still disappears right away, and so do accessories hidden in the settings, at the next restart.
- An empty list of arm profiles counts as a failed read. Before, the security system showed "Off", even when armed, and the arm profile switches were removed.
- A connection cut in the middle of an answer is now an error. Before, the plugin waited forever: the regular check of the alarm stopped without showing a fault, and a cut at startup could stop the plugin from starting.

## 0.6.11 (2026-12-29)
Documentation only, no change in behaviour:
- README and Support tab: the SuperLink siren is now validated on real hardware.
- README and Support tab: the Action Button (USL-Button) and the key fob act in Protect. Their presses are not available in Home.

## 0.6.10 (2026-12-29)
Documentation only, no change in behaviour:
- README: **Certified by Homebridge** badge. It shows the result of the latest automatic Homebridge check.

## 0.6.9 (2026-12-29)
Documentation only, no change in behaviour:
- README: SuperLink door (Entry) and Environmental sensors are now validated on real hardware, behind a SuperLink gateway. The SuperLink table says what has been tested and what has not.
- README: how names and firmware versions follow Protect (0.6.3 to 0.6.6), and the `Device list failed` message.
- Support tab: new **SuperLink sensors and devices** section.

## 0.6.8 (2026-12-28)
Homebridge starting while the console is offline or still booting (found in the Homebridge plugin review):
- Accessories are only removed after a complete device list from the console. Before, a failed list at startup removed every sensor, siren, relay and Alarm Hub, with their rooms and automations. Devices of a family the console answers with "not found" (HTTP 404) are kept too, and an answer that is not a list counts as a failure.
- The security system shows **No Response** until the arm profiles have been read once. Before, it showed "Off", even when armed. Arm profile switches do the same, and are no longer removed when the profiles cannot be read.
- With `tlsFingerprint`, the plugin tries again until the console answers with the pinned certificate (after 5 s, then every minute at most). Before, one failed connection at startup stopped it until a restart. Still nothing is sent before the certificate has been checked.
- Stopping Homebridge while a websocket is connecting no longer raises an unhandled error.

## 0.6.7 (2026-12-28)
No change in behaviour, same code as 0.6.6:
- Republished because npmjs.com showed no README for 0.6.3 to 0.6.6, although the README was in the package.

## 0.6.6 (2026-12-28)
- Names: a device renamed in Protect is now renamed in HomeKit too, live and at startup, as are its services, relay outputs and inputs, and Alarm Hub zones. Before, a device kept the name it had when Homebridge first saw it. A service renamed in the Home app keeps that name. Home may keep the name it stored when the accessory was added: rename it there in that case.

## 0.6.5 (2026-12-27)
- Security: `ws` updated from 8.23.2 to 8.23.4, which fixes two denial-of-service vulnerabilities (GHSA-8862-65x6-997w and GHSA-25qv-j4h4-x525). No change in behaviour.

## 0.6.4 (2026-12-27)
- Firmware of devices and of the security system: Home could keep showing `0.0` with 0.6.3. The version is now restored as soon as Homebridge starts, and a new version makes Apple Home read the accessories again.

## 0.6.3 (2026-12-27)
- Sensors, sirens, relays and hubs show the UniFi Protect version as their firmware in Home, like the security system, instead of `0.0`. The official API does not report the firmware of each device.

## 0.6.2 (2026-12-25)
Documentation only, no change in behaviour:
- README: the OpenSSF Scorecard badge shows the score again. It displayed "invalid repo path" because the Scorecard API kept serving an outdated error for this repository; the badge now reads the published score in a way that avoids it.

## 0.6.1 (2026-12-24)
Documentation only, no change in behaviour:
- README: the troubleshooting table covers the messages added in 0.5.2, 0.5.3 and 0.6.0 (actions refused from a switch, panic button, invalid values, device health).
- README: corrected when removed devices leave HomeKit, which services report tampering, low battery and faults, and the minimum Node.js versions.
- Support tab: new **Device health** section, and the messages for actions refused by default.

## 0.6.0 (2026-12-22)
Stable release, same code as 0.6.0-beta.5. New since 0.5.4:
- **Settings and Support tabs** in the Homebridge UI plugin settings: the usual configuration form, and a short user guide. Static page only: no server script, no new dependency, no network request.
- **Device health** (`deviceHealth`, on by default): offline devices, low batteries and tampering are logged once when they change, and an offline sensor shows as **Fault** in Home. With `offlineDeviceFault` (off by default), the security system also shows **Fault** while a device is offline.
- **Arm profile switches** (`profileSwitches`, off by default): one switch per Protect arm profile.
- **Panic button** (`panicSwitch`) and **siren test** (`sirenTestSwitch`), both off by default. They follow the official API documentation and have **not** been tested on real SuperLink hardware.

## 0.6.0-beta.5 (2026-12-16)
- Plugin settings page: on a first install (no configuration yet), the Settings tab now shows the configuration form. Before, it stayed empty because the Homebridge UI only draws the form once a configuration exists. The page now creates an empty one in the window; nothing is written to config.json until you press Save.

## 0.6.0-beta.4 (2026-12-15)
- Plugin settings page: the logo is back at the top (shipped with the plugin, no image loaded from the internet), with the installed version. The Support tab is laid out in coloured sections, with numbered setup steps and a troubleshooting table.

## 0.6.0-beta.3 (2026-12-15)
Includes the 0.5.4 documentation change (OpenSSF Best Practices badge).

- **Settings and Support tabs** in the Homebridge UI plugin settings: **Settings** shows the usual configuration form, **Support** a short user guide (getting started, using it in Apple Home, extra switches, troubleshooting) and links to the README, changelog, issues and security policy. Static page only: no server script, no new dependency, no network request.

## 0.5.4 (2026-12-15)
Documentation only, no change in behaviour:
- README: OpenSSF Best Practices badge (passing).

## 0.6.0-beta.2 (2026-12-15)
Same security fixes as 0.5.3.

## 0.5.3 (2026-12-15)
Security fixes, from an audit of the whole repository:
- **Relay outputs are read-only by default.** A HomeKit switch, unlike the security system, needs no Face ID, Touch ID or unlock: Siri on a HomePod or a locked iPhone could switch a relay that drives a gate, a door strike or a siren. Switching an output from HomeKit is now refused (the switch snaps back). Set `relayOutputsControl: true` to allow it. Relay inputs (contact sensors) are unchanged.
- Legacy backend: a compressed websocket frame can no longer expand beyond 16 MB, so a malicious console or an attacker on an unverified TLS connection cannot exhaust Homebridge's memory.
- Without `tlsFingerprint`, the "TLS certificate is NOT verified" warning is now also logged when the certificate cannot be read at startup.
- `refreshInterval`, `momentaryResetSeconds` and `excludeDevices` are now checked at startup, not only by the Homebridge UI form: an invalid value (for example `refreshInterval: 0`, which polled the console without pause) falls back to the default with a warning.

## 0.6.0-beta.1 (2026-12-14)
Includes the 0.5.2 security fix (siren switches no longer stop a siren by default).

New, all optional. The panic button and the siren test follow the official API documentation and have **not** been tested on real SuperLink hardware.
- **Panic button** (`panicSwitch`, off by default): a switch that raises the alarm. With `panicWebhookId`, it fires an Alarm Manager **Webhook** trigger (`POST /v1/alarm-manager/webhook/{id}`), so Protect runs that alarm's actions; without it, it plays every siren for `sirenDuration`. Turning it off never stops a siren. The trigger ID is validated and kept out of the logs.
- **Siren test** (`sirenTestSwitch`, off by default): a switch that plays the 5-second test sound of every siren (`POST /v1/sirens/{id}/test-sound`).
- **Arm profile switches** (`profileSwitches`, off by default): one switch per Protect arm profile, on while armed, to reach profiles beyond Home / Away / Night. Switches follow profiles added, renamed or removed in Protect. Turning one off is refused unless `profileSwitchesDisarm` is set, because a switch, unlike the security system, needs no Face ID, Touch ID or unlock.
- **Device health** (`deviceHealth`, on by default): offline devices, low batteries and tampering are logged once when they change, and an offline sensor shows as **Fault** in Home. With `offlineDeviceFault` (off by default), the security system also shows **Fault** while a device is offline. Control characters in device names are stripped from these log lines, and profile titles are cleaned before they become HomeKit names.

## 0.5.2 (2026-12-14)
Security fix:
- A siren switch can no longer **stop** a siren by default. A HomeKit switch, unlike the security system, is not a secure accessory: Siri on a HomePod or a locked iPhone could turn it off without Face ID, Touch ID or a passcode, and silence an alarm. Turning the switch off is now refused (the switch snaps back on). Set `sirenSwitchCanStop: true` to restore the old behaviour. Playing a siren from its switch is unchanged.

## 0.5.1 (2026-12-14)
Documentation only, no change in behaviour:
- README: the status is now "stable" instead of "beta".
- README: how to install a pre-release (npm `beta` tag) as an option.

## 0.5.0 (2026-12-14)
Stable release, same content as 0.5.0-beta.1:
- The security system's Accessory Information (Home app) shows the console's MAC address as its serial number and the UniFi Protect version as its firmware.

## 0.5.0-beta.1 (2026-12-14)
- The security system's Accessory Information (Home app) now shows the console's MAC address as its serial number (the form UniFi uses, e.g. `70A741123456`, from `GET /v1/nvrs`) and the UniFi Protect version as its firmware (from `GET /v1/meta/info`), instead of the console's IP address and `0.0`. The version is read again when the device websocket reconnects, so it follows Protect updates. If the console does not answer, the serial number stays the configured host.

## 0.4.1 (2026-12-13)
Changes for the "Verified by Homebridge" checks, no change in behaviour:
- `package.json` declares the `supports-hap` keyword (the plugin publishes its accessories over HAP).
- `config.schema.json` lists the required settings (`name`, `host`, `apiKey`) in a `required` array at the object level instead of a `required: true` flag on each field.
- A build tool archive committed by mistake was removed from the repository (it was never in the npm package).

## 0.4.0 (2026-12-13)
First stable release, same features as 0.4.0-beta.4, plus:
- Stable versions are published under the npm `latest` tag again and pre-releases under `beta`; the publish workflow checks that the GitHub pre-release flag matches the version.
- README: the downloads badge is gone (it showed "package not found or too new").
- Property-based (fuzz) tests with fast-check for everything that parses data from the console: update packets, arm profiles, device updates, host and fingerprint settings.
- Device updates from the websocket can no longer change the prototype of the cached device through a `__proto__`, `constructor` or `prototype` key (found by the new fuzz tests).
- Each GitHub release now carries the package tarball with a signed SLSA build provenance (Sigstore bundle and in-toto statement), verifiable with `gh attestation verify`.

## 0.4.0-beta.4 (2026-12-13)
- New README header: centered logo, title, badges and tagline.
- Every release, pre-releases included, is now published under the npm `latest` tag, so the npm page and a plain `npm install` always get the newest version.

## 0.4.0-beta.3 (2026-12-13)
SuperLink sensors and sirens, prepared from the official API documentation (no real hardware yet).

Fixes
- Smoke and CO alarms now end when Protect closes the event. The events websocket sends the end as a partial update (only `id` and `end`), which was ignored, so the alarm stayed on for 15 minutes.
- Sensors only get the services they really have: a contact only on a door, window or garage mount; leak only on a leak mount or with a leak probe enabled; no environmental or motion services on a leak mount; motion follows the setting in Protect.
- `sirenDuration` values other than 5, 10, 20 or 30 s are rounded up to a supported value (with a warning) instead of being rejected by the console.

New
- Logo, shown at the top of the README and in the plugin settings of the Homebridge UI.
- Services follow changes made in Protect (mount type, motion detection on or off) without a restart.
- Smoke detector faults (`sensorSmokeFault`, `sensorCoFault`, `sensorSmokeEndOfLife`) show as **Fault** in Home.
- Battery service for wireless sirens.
- With `debug`, the raw payload of each device is logged once at startup, to help validate new hardware.
- Tests for every accessory type, with a minimal HomeKit stand-in and payloads shaped like the official API.

## 0.4.0-beta.2 (2026-12-13)
- First release built and published by GitHub Actions: npm trusted publishing with signed provenance, staged on npm (malware scan, then maintainer approval with 2FA).
- No functional change from 0.4.0-beta.1.

## 0.4.0-beta.1 (2026-12-13)
First public release (npm `beta` tag).

Security
- Console certificate pinning (`tlsFingerprint`). Every HTTPS and websocket connection is checked; on mismatch nothing is sent, so the API key never leaves for an impostor. Without a pin, the log shows the fingerprint to use.
- `host` is validated (no scheme, path or credentials); identifiers are URL-encoded in API paths.
- Response size capped (16 MB) for HTTP and websockets; websocket redirects are refused.
- Exact dependency versions, install scripts disabled, npm trusted publishing with signed provenance.
- GitHub Actions pinned to commit SHAs, least-privilege permissions, CodeQL, Dependabot, dependency review and OpenSSF Scorecard.

Other changes
- Configuration screen and README in English; default security system name is now "Alarm".
- Declares Node.js 26 support.
- Automated tests (`npm test`) and CI on Node.js 20, 22, 24 and 26.

## 0.3.1 (2026-12-13)
- New identifier for the security system accessory: the Home app kept the 0.2 metadata ("Off" only) in cache. The accessory reappears with all its modes; move it back to its room.

## 0.3.0 (2026-12-13)
- Profiles named "Away"/"Absence", "Home"/"Stay"/"Domicile" and "Night"/"Nuit" are mapped to HomeKit modes automatically when no mapping is configured (Protect 7.4 creates "Away" and "Night").
- Respects the integration API rate limit (10 requests/s): calls are spaced out and retried on HTTP 429.

## 0.2.0 (2026-12-13)
- Checked against the official UniFi Protect 7.4.114 API: arm routes (`/v1/external/arm-profiles`), `externalArmProfile` websocket updates, sirens (5/10/20/30 s), relays, Alarm Hub (`linkstation`) and sensors.
- A failure to read the arm profiles at startup is now logged as an error (it used to be visible in debug only), with a hint to enable Alarm Security in Protect.
- Unknown profile states are logged once (the 7.4 docs do not list the possible values).

## 0.1.0 (2026-11-21)
- Initial version.
