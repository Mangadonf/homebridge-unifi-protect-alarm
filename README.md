<div align="center">

<img src="https://raw.githubusercontent.com/Mangadonf/homebridge-unifi-protect-alarm/main/images/logo.png" alt="UniFi Protect Alarm logo" width="200">

# Homebridge UniFi Protect Alarm

[![certified-by-homebridge](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/homebridge-unifi-protect-alarm.json&style=for-the-badge&labelColor=555&logo=homebridge&logoColor=white)](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge)
[![Latest version](https://img.shields.io/npm/v/homebridge-unifi-protect-alarm/latest?style=for-the-badge&labelColor=555&color=0559C9&logo=npm&logoColor=white&label=latest%20version)](https://www.npmjs.com/package/homebridge-unifi-protect-alarm)
[![CI](https://img.shields.io/github/actions/workflow/status/Mangadonf/homebridge-unifi-protect-alarm/ci.yml?branch=main&style=for-the-badge&labelColor=555&logo=githubactions&logoColor=white&label=CI)](https://github.com/Mangadonf/homebridge-unifi-protect-alarm/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/Mangadonf/homebridge-unifi-protect-alarm?style=for-the-badge&labelColor=555&color=0559C9&label=license)](https://github.com/Mangadonf/homebridge-unifi-protect-alarm/blob/main/LICENSE)

[![CodeQL](https://img.shields.io/github/actions/workflow/status/Mangadonf/homebridge-unifi-protect-alarm/codeql.yml?branch=main&style=for-the-badge&labelColor=555&logo=github&logoColor=white&label=CodeQL)](https://github.com/Mangadonf/homebridge-unifi-protect-alarm/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.scorecard.dev%2Fprojects%2Fgithub.com%2FMangadonf%2Fhomebridge-unifi-protect-alarm%3Fbadge%3D1&query=%24.score&style=for-the-badge&labelColor=555&color=97CA00&label=OpenSSF%20Scorecard)](https://scorecard.dev/viewer/?uri=github.com/Mangadonf/homebridge-unifi-protect-alarm)
[![OpenSSF Best Practices](https://img.shields.io/cii/level/18219?style=for-the-badge&labelColor=555&label=OpenSSF%20Best%20Practices)](https://www.bestpractices.dev/projects/18219)

## Arm, disarm and get alerts from your UniFi Protect alarm right in Apple Home, with [Homebridge](https://homebridge.io).

</div>

---

A [Homebridge](https://homebridge.io) plugin that brings the **UniFi Protect alarm** (Alarm Security, Protect 7.4+) into **Apple Home as a native security system**.

Arm and disarm from the Home app, Control Center, Siri, your Apple Watch or automations. Get HomeKit's critical **"Triggered"** notifications when Protect detects an intrusion. Optionally, expose UniFi **SuperLink** sensors, sirens and relays too.

The plugin talks **only to your own console**, using the **official UniFi Protect integration API** and an API key. No cloud, no UniFi account password.

> **A companion to [homebridge-unifi-protect](https://github.com/hjdhjd/homebridge-unifi-protect), not a replacement.** That plugin, by [@hjdhjd](https://github.com/hjdhjd), is the reference UniFi Protect plugin for Homebridge, Verified by Homebridge ([npm](https://www.npmjs.com/package/homebridge-unifi-protect)). It handles cameras, doorbells, lights, chimes and more. This plugin adds only what it does not cover: the **Protect alarm** as a HomeKit security system, plus optional SuperLink alarm accessories. Install both side by side.

> **Built with AI, openly.** This plugin was vibe-coded with [Claude](https://claude.ai) (Anthropic). I described the goal, tested every step on my own UniFi setup and reviewed the result, while Claude wrote most of the code, the tests and this documentation. It is used daily at home, but read the code, check the [Security](#security) section and report anything odd.

> **Status:** stable. Arming, disarming, mode sync and camera triggers are validated on a UNVR running Protect 7.4, and so are SuperLink door and window (Entry) sensors, the Environmental sensor with its leak detection, and the SuperLink siren, behind a SuperLink gateway. The other SuperLink devices and the Alarm Hub follow the official API documentation; reports from real hardware are welcome. See [what has been tested](#superlink-accessories).

---

## Contents

- [Features](#features)
- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Step 1: prepare UniFi Protect](#step-1-prepare-unifi-protect)
- [Step 2: install the plugin](#step-2-install-the-plugin)
- [Step 3: configure](#step-3-configure)
- [Step 4: secure the connection (recommended)](#step-4-secure-the-connection-recommended)
- [Configuration reference](#configuration-reference)
- [Using it in Apple Home](#using-it-in-apple-home)
- [Extra switches](#extra-switches)
- [SuperLink accessories](#superlink-accessories)
- [Behaviour details](#behaviour-details)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [Known limitations](#known-limitations)
- [Security](#security)
- [Development](#development)
- [Credits](#credits)
- [Disclaimer](#disclaimer)
- [License](#license)

---

## Features

**Security system**

| Apple Home | UniFi Protect |
|---|---|
| **Home / Away / Night / Off** | one arm profile per mode (auto-detected by name, or mapped explicitly) |
| **Arming…** | exit delay running (profile state `arming`) |
| **Triggered**, with critical notification | intrusion confirmed (`breached`), optionally as soon as the entry delay starts (`breaching`) |
| Mode changes made elsewhere (key fob, Action Button, schedule, Protect app, web UI) | reflected in Home in about a second (websocket) |
| **No Response** | the alarm state has not been read yet, for example when Homebridge starts while the console is offline |
| **Fault** status | console unreachable; optionally, a device offline (`offlineDeviceFault`) |
| **Tampered** status | any sensor or Alarm Hub reports tampering |

**Extra switches** (optional, off by default): a **panic button** that raises the alarm, a **siren test**, and **one switch per arm profile**. See [Extra switches](#extra-switches).

**Device health**: offline devices, low batteries and tampering are logged when they change, and an offline sensor shows as a **Fault** in Home.

**Accessories** (optional): door, window and garage contacts, motion, glass break, leak, smoke and CO, temperature, humidity and light, sirens, relays and Alarm Hub wired zones. See [SuperLink accessories](#superlink-accessories).

**Reliability**
- Real-time updates over the official websockets, with polling as a safety net.
- Automatic reconnection with exponential backoff.
- Respects the API rate limit (10 requests per second), with automatic retry on HTTP 429.
- Never shows a state it has not read from the console.
- Follows Protect: devices added, renamed or removed there are updated in Home without a restart.

**Security**
- Official API key, no account password (except the optional legacy mode).
- Certificate pinning for the console's self-signed certificate, so the API key cannot be intercepted on your network.
- One runtime dependency, signed npm provenance, hardened CI. See [Security](#security).

## How it works

```
 Apple Home / Siri / automations
            │  HomeKit
            ▼
 Homebridge ── homebridge-unifi-protect-alarm
            │  HTTPS + WSS, API key, pinned certificate
            ▼
 UniFi console (UNVR, UDM, UCK…) ── UniFi Protect ── Alarm Security
                                                        ├─ arm profiles (Away, Night…)
                                                        ├─ camera triggers (person detection)
                                                        └─ SuperLink sensors, sirens, relays
```

- Protect stays in charge of the alarm logic: triggers, delays, sirens and notifications are configured in Protect.
- The plugin mirrors the arm profiles to HomeKit and sends arm and disarm commands.
- Arming a mode in Home arms the matching Protect profile. Choosing **Off** disarms every active profile.

## Requirements

| | |
|---|---|
| UniFi Protect | **7.4 or later**, with **Alarm Security** enabled. Older versions: see `alarmBackend: "legacy"`. |
| Console | Any console running Protect: UNVR, UNVR Pro, UDM / UDM Pro / UDM SE, UCG, Cloud Key Gen2+… |
| Homebridge | 1.8 or later; 2.x supported |
| Node.js | 20 (20.18 or later), 22 (22.10 or later), 24 or 26 |
| Apple Home | A **home hub** (Apple TV or HomePod) for remote control, notifications and automations |

## Step 1: prepare UniFi Protect

1. **Enable Alarm Security.** In Protect, go to **Settings → Alarm Security** (the menu name may vary slightly between versions) and choose Protect as the alarm manager. Protect 7.4 then creates two arm profiles: **Away** and **Night**.
2. **Configure each profile:**
   - **Triggers:** which cameras and sensors can trigger the alarm. Camera triggers use **person detection**, so only cameras with smart detection (G4, G5, G6 and AI series, or older cameras behind an AI Port) can be used.
   - **Exit and entry delays.**
   - **Actions:** sirens, notifications, relays.
3. **Optional:** add a **Home** (or "Stay") profile if you want the HomeKit *Home* mode. For example, use perimeter sensors only.
4. **Create an API key:** Protect → **Settings → Integrations → Create API Key**. Copy it; it is shown only once.

> Tip: test each profile from the Protect app first. The plugin can only arm what Protect can arm.

## Step 2: install the plugin

**Homebridge UI (recommended):** open **Plugins**, search for **UniFi Protect Alarm**, then install it.

**Command line:**

```bash
npm install homebridge-unifi-protect-alarm
```

**Pre-releases (optional):** stable versions are published under the npm `latest` tag. To try a pre-release before it ships, install `homebridge-unifi-protect-alarm@beta` (in the Homebridge UI: the plugin's menu → **Install Alternate Version**). Go back to `@latest` at any time.

**Run it in a child bridge.** In the Homebridge UI, open the plugin's menu → **Bridge Settings** → enable the child bridge. Then restarting or crashing another plugin never takes your alarm down, and the alarm restarts in seconds.

## Step 3: configure

In the Homebridge UI, the plugin settings open on two tabs: **Settings**, the configuration form, and **Support**, a short user guide (getting started, Apple Home, troubleshooting) with links to this page, the changelog and the issues.

The minimum configuration needs only the console address and the API key:

```json
{
  "platform": "UniFiProtectAlarm",
  "name": "UniFi Protect Alarm",
  "host": "192.168.1.1",
  "apiKey": "YOUR-API-KEY"
}
```

Restart the plugin and check the log:

```
Connected to UniFi Protect 7.4.114 on 192.168.1.1
Arm profiles: "Away" [66f…] = disarmed, "Night" [66f…] = disarmed
Security system modes: Away, Night, Off
```

Then open the Home app. The security system appears in the Homebridge bridge's default room: move it to the room you want.

**Profile mapping.** By default, profiles are matched to HomeKit modes by name (case-insensitive):

| HomeKit mode | Matching profile names |
|---|---|
| Away | `Away`, `Absence`, `Absent`, `Armed Away` |
| Home | `Home`, `Stay`, `Domicile`, `Maison`, `Present`, `Présent` |
| Night | `Night`, `Nuit`, `Sleep` |

If there is a single profile, it is used for Away. Otherwise, map the profiles explicitly with their exact title or ID; the IDs are printed in the log at startup:

```json
"profiles": { "away": "Away", "stay": "Perimeter", "night": "Night" }
```

A HomeKit mode without a profile is simply not offered in the Home app.

## Step 4: secure the connection (recommended)

UniFi consoles use a **self-signed certificate**. Without extra configuration, the connection is encrypted but the console's identity is not verified. Another device on your network could then impersonate the console and capture your API key.

**Pin the console certificate:**

1. Start the plugin without `tlsFingerprint`. The log shows:
   ```
   TLS certificate of 192.168.1.1 is NOT verified. To protect the API key against interception, set "tlsFingerprint" to AB:CD:…:EF
   ```
   This first check reads the certificate only; nothing is sent to the console.
2. Copy that value into **Console certificate fingerprint** in the plugin settings, or into the config:
   ```json
   "tlsFingerprint": "AB:CD:…:EF"
   ```
3. Restart. The log now shows `TLS certificate of 192.168.1.1 pinned`.

From then on, **every** connection (HTTP and websockets) is checked against this certificate. If it does not match, the plugin sends nothing, logs an error and tries again later (every minute at most). A console that is offline when Homebridge starts is handled the same way: no restart is needed.

> **When the console certificate changes** (UniFi OS update, factory reset, new console), the plugin logs a *fingerprint mismatch* error that shows the new value, and the alarm shows **No Response**. Check that the change is expected, then update `tlsFingerprint`.
>
> To check the fingerprint independently, run `openssl s_client -connect 192.168.1.1:443 </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256` from a trusted computer.

If your console uses a certificate from a public CA (for example Let's Encrypt) that matches the host name you configure, set `"verifySsl": true` instead.

Also recommended:
- Create an API key dedicated to Homebridge, so you can revoke it independently.
- Restrict access to the Homebridge UI, because it stores the key in `config.json`.

## Configuration reference

| Option | Type | Default | Description |
|---|---|---|---|
| `platform` | string | | Must be `UniFiProtectAlarm`. |
| `name` | string | `UniFi Protect Alarm` | Platform name in the Homebridge logs. |
| `host` | string | **required** | Console IP address or host name, optionally `:port`. No `https://`, no path. |
| `apiKey` | string | **required** | Protect integration API key. |
| `tlsFingerprint` | string | | SHA-256 fingerprint of the console certificate (64 hex digits, colons optional). See [Step 4](#step-4-secure-the-connection-recommended). |
| `verifySsl` | boolean | `false` | Verify the certificate against public CAs and the host name. |
| `alarmBackend` | `public` \| `legacy` | `public` | `public`: official API (Protect 7.4+). `legacy`: private UniFi OS API for Protect before 7.4. |
| `username` / `password` | string | | `legacy` only: local Super Admin account **without MFA**. |
| `securitySystemName` | string | `Alarm` | Name given to the security system when it is first created. |
| `profiles.away` / `.stay` / `.night` | string | | Exact title or ID of the Protect arm profile for each HomeKit mode. |
| `unmappedProfileMode` | `away` \| `stay` \| `night` | `away` | Mode shown in Home when a profile that is not mapped is armed (key fob, schedule…). |
| `triggerOnEntryDelay` | boolean | `false` | Show **Triggered** as soon as the entry delay starts, instead of when it expires. |
| `exposeSensors` | boolean | `true` | Expose SuperLink / BLE sensors. |
| `exposeEnvironment` | boolean | `true` | Add temperature, humidity and light services when sensors report them. |
| `exposeSirens` | boolean | `true` | Expose sirens as switches. |
| `sirenDuration` | 5 \| 10 \| 20 \| 30 | `30` | How long a siren plays when switched on from HomeKit, in seconds. |
| `sirenSwitchCanStop` | boolean | `false` | Allow turning a siren switch off to stop the siren. Off by default: a switch needs no authentication, so Siri on a HomePod or a locked iPhone could silence an alarm. |
| `exposeRelays` | boolean | `true` | Expose relay outputs (switches) and inputs (contact sensors). |
| `relayOutputsControl` | boolean | `false` | Allow switching relay outputs from HomeKit. Off by default: outputs are read-only, because a switch needs no authentication and a relay may drive a gate, a door strike or a siren. |
| `exposeAlarmHubZones` | boolean | `true` | Expose Alarm Hub wired zones. |
| `momentaryResetSeconds` | integer, 5 to 3600 | `30` | How long a momentary detection (glass break, or a smoke or CO alarm already over) stays active. |
| `excludeDevices` | string[] | `[]` | IDs, MAC addresses or names of devices to hide. |
| `refreshInterval` | integer, 60 to 86400 | `300` | Full device resynchronisation interval, in seconds. |
| `deviceHealth` | boolean | `true` | Log when a device goes offline or comes back, reports a low battery or tampering; an offline sensor shows as a **Fault** in Home. |
| `offlineDeviceFault` | boolean | `false` | Also show a **Fault** on the security system while any exposed device is offline. |
| `profileSwitches` | boolean | `false` | One switch per Protect arm profile (on = armed). See [Extra switches](#extra-switches). |
| `profileSwitchesDisarm` | boolean | `false` | Allow turning a profile switch off to disarm. Off by default because a switch needs no authentication. |
| `panicSwitch` | boolean | `false` | Panic button: a switch that raises the alarm. |
| `panicWebhookId` | string | | ID of an Alarm Manager **Webhook** trigger fired by the panic button. Empty: the panic button plays every siren for `sirenDuration`. |
| `sirenTestSwitch` | boolean | `false` | A switch that plays the 5-second test sound of every siren. |
| `debug` | boolean | `false` | Log raw websocket messages, useful to report a new device type. |

Full example:

```json
{
  "platform": "UniFiProtectAlarm",
  "name": "UniFi Protect Alarm",
  "host": "192.168.1.1",
  "apiKey": "YOUR-API-KEY",
  "tlsFingerprint": "AB:CD:EF:…",
  "securitySystemName": "Alarm",
  "profiles": { "away": "Away", "night": "Night" },
  "unmappedProfileMode": "away",
  "triggerOnEntryDelay": false,
  "exposeSensors": true,
  "exposeSirens": true,
  "sirenDuration": 30,
  "excludeDevices": ["Garage door sensor"]
}
```

## Using it in Apple Home

- **Arm or disarm:** tap the security system tile, or ask Siri ("Set the alarm to Away", "Turn off the alarm").
- **Disarming and authentication:** Apple Home only asks you to authenticate when the device is locked. See [Disarming and device authentication](#disarming-and-device-authentication).
- **Notifications:** in the accessory settings, enable notifications. **Triggered** is delivered as a critical alert that can bypass Focus and silent mode.
- **Automations:** use the alarm state as a trigger, for example turn every light on when it is triggered, or arm Away when the last person leaves. Use the security system as an action, for example arm Night at bedtime.
- **Family members:** share the home with them in Apple Home. They can arm and disarm without a UniFi account.

### Disarming and device authentication

HomeKit classes security systems, like locks and garage doors, as *secure accessories*. Apple only lets you control them from a device that is **unlocked**. It does not ask you to authenticate again for each action. What you see depends on how the device is unlocked:

| Device | Unlocked (normal use) | Locked |
|---|---|---|
| iPhone, iPad | Home app, Control Center and widgets act immediately. | Lock screen, Control Center or Siri ask you to unlock first with Face ID, Touch ID or the passcode. |
| Apple Watch | Acts immediately while the watch is on your wrist and unlocked, with its passcode or by unlocking your iPhone. | Asks for the watch passcode. |
| Mac | Home app acts immediately in your open session. | Unlock the Mac first with Touch ID, your password or Apple Watch. |
| Apple Vision Pro | Acts immediately while you wear it, unlocked with Optic ID or the passcode. | Unlock with Optic ID or the passcode first. |

Shared devices such as HomePod and Apple TV, and Siri in general, follow Apple's own rules for secure accessories. These rules can differ by device and software version, and Siri may ask you to finish on your iPhone.

The plugin cannot change any of this. It cannot add a Face ID prompt in an unlocked Home app, and it cannot remove the prompt on a locked device. Protect the alarm the same way you protect your devices: use a passcode on each of them, and share the home only with people you trust.

## Extra switches

All three are **off by default**. Turn them on under **Extra switches** in the plugin settings.

- **Arm profiles** (`profileSwitches`): one switch per Protect arm profile, named after it, on while the profile is arming, armed or in alarm. Use it for profiles beyond Home / Away / Night (for example "Garage only"). Unlike the security system, a profile switch does not disarm the other profiles: Protect decides, as in its own app. **Turning a profile switch off is refused by default** (`profileSwitchesDisarm: false`): a switch is not a HomeKit secure accessory, so Siri on a HomePod or a locked iPhone could disarm without Face ID, Touch ID or a passcode. Disarm with the security system, which does ask for them. The Home / Away / Night mapping itself stays in `profiles` (exact title or ID), with names such as Away, Home, Night, Absence, Domicile or Nuit detected automatically.
- **Panic** (`panicSwitch`): turning it on raises the alarm.
  - With `panicWebhookId` (recommended): in **Protect > Alarm Manager**, create an alarm with a **Webhook** trigger and the actions you want (sirens, lights, notifications, recordings), and copy the trigger ID. The switch fires that webhook, then turns itself off after a second.
  - Without it: the switch plays every siren for `sirenDuration` seconds and stays on meanwhile.
  - Turning the switch off never stops a siren, so nobody can silence an alarm with "Hey Siri, turn off Panic". Disarm the security system instead.
  - Anyone, and any automation, that can turn this switch on sets off the alarm. HomeKit does not ask for authentication on a switch, unlike on the security system. Keep it out of scenes, and in a room where "turn on all the switches" will not reach it.
- **Siren test** (`sirenTestSwitch`): plays the 5-second test sound of every siren (`POST /v1/sirens/{id}/test-sound`), then turns itself off.

The panic button and the siren test use every siren on the console that is not in `excludeDevices`, even when `exposeSirens` is off. They follow the official API documentation and have **not been tested on real hardware** yet, unlike the siren's own switch.

## SuperLink accessories

Adopt the SuperLink gateway and its devices in UniFi Protect first. They then appear in Home by themselves, with the name they have in Protect. The gateway itself has no accessory.

| Device | HomeKit services | Tested on real hardware |
|---|---|---|
| Entry Sensor (door, window, garage mount) | Contact sensor, battery, tamper | **Yes**, on a door and a window |
| Motion Sensor | Motion sensor (+ temperature, humidity, light when reported) | Not yet |
| Glass Break | Glass break detection (momentary, shown as a motion sensor) | Not yet |
| Environmental / Leak | Temperature, humidity and light; leak sensor on a leak mount or when a leak probe is enabled | **Yes** (Environmental sensor, with leak detection) |
| Smoke / CO | Smoke detector and CO detector; detector faults (smoke, CO, end of life) as **Fault** status | Not yet |
| Siren (SuperLink / PoE) | Switch (play; stop only with `sirenSwitchCanStop`), battery for wireless sirens | **Yes** for the SuperLink siren; PoE siren not yet |
| Relay | Outputs as switches (read-only unless `relayOutputsControl`), inputs as contact sensors | Not yet |
| Alarm Hub | Each wired zone as a contact, motion or smoke sensor, depending on its type | Not yet |
| Key Fob | No accessory: it drives the alarm, and the result shows on the security system | Not yet |
| Action Button (USL-Button) | Presses are not available in Home. Choose what the button does in Protect (arm, disarm, siren, relay…): when it arms or disarms, the result shows on the security system | Not yet |

Services follow the settings in Protect: changing a sensor's mount type (for example from door to leak) or turning motion detection off updates its services in Home, without a restart. Contact, motion, glass break, leak, smoke and CO services also report tampering, low battery and, when the sensor is offline, a **Fault**. Temperature, humidity and light services only show whether the sensor is online.

**Tested on real hardware** means in use on the maintainer's own installation, behind a SuperLink gateway. The devices marked "Not yet" follow the official API documentation: test them before you rely on them.

**If a device shows the wrong services**, enable `debug`, restart Homebridge and open an [issue](https://github.com/Mangadonf/homebridge-unifi-protect-alarm/issues) with the `[device]` line of that device (one JSON line per device, logged at startup) and the `[ws events]` lines logged while you trigger it. Remove the MAC address and names first.

Cameras are **not** exposed by this plugin: use [homebridge-unifi-protect](https://github.com/hjdhjd/homebridge-unifi-protect) for cameras, doorbells and other Protect devices. Both plugins work side by side, each with its own API key. If both expose the same sensors, hide the duplicates in one of them, for example with `excludeDevices` here.

## Behaviour details

- **One mode at a time.** Arming a mode first disarms any other active profile.
- **Off** disarms every active profile, including after a trigger.
- **Arming from elsewhere** (key fob, Protect app, schedule) is reflected in Home. An armed profile that is not mapped to a HomeKit mode is shown as `unmappedProfileMode`.
- **Real-time updates** come from the official websockets (`subscribe/updates`, `subscribe/devices`, `subscribe/events`). Polling is a safety net: every 60 s while the websocket is up, every 10 s while it is down, plus a full device resync every `refreshInterval`.
- **Rate limit:** calls are serialised and spaced at least 150 ms apart, and retried up to 4 times on HTTP 429.
- **Unknown states** reported by Protect are logged once and treated as disarmed.
- **Names:** a device renamed in Protect is renamed in HomeKit too, live or at the next start. A service you renamed in the Home app keeps your name. Home may keep the name it stored when the accessory was added: rename it there in that case.
- **Firmware:** devices show the UniFi Protect version as their firmware in Home, because the official API does not report the firmware of each device.
- **Accessory cleanup:** a device removed from Protect is removed from HomeKit right away. If the plugin missed the removal (Homebridge was stopped, for example), the accessory is kept, shown as inactive where HomeKit allows it, and removed once the device has been missing from the console's answers for an hour. One incomplete answer, or a console that cannot be read, removes nothing: accessories keep their rooms and automations. Accessories you turn off or exclude in the settings are removed at the next restart.

## Troubleshooting

| Log message | Cause and fix |
|---|---|
| `Missing "host" or "apiKey" in config` | Fill in both fields. |
| `"host" must be a valid IP address or host name…` | Look for a typing mistake (each number of an IP address is 255 at most, a port 65535), and remove `https://`, any path, or `user@`. The plugin stays disabled until then. |
| `"apiKey" contains a space…` | The key was not copied correctly. Paste it again from Protect. The plugin stays disabled until then. |
| `TLS certificate … is NOT verified` | Not an error, but your API key is exposed on the network: [pin the certificate](#step-4-secure-the-connection-recommended). |
| `cannot read the console certificate… Retrying until it succeeds` | The console is offline or still booting. The plugin connects by itself once it is back. |
| `TLS certificate fingerprint mismatch` | The console certificate changed. If expected (update, reset), copy the new value into `tlsFingerprint`. If not, investigate your network. |
| `API key rejected (HTTP 401/403)` | Key revoked or mistyped. Create a new one in Protect → Integrations. |
| `Cannot reach the Protect integration API` | Wrong address, console offline, or a firewall between Homebridge and the console. |
| `Cannot read the arm profiles… Alarm Security` | Alarm Security is not enabled in Protect, or Protect is older than 7.4. |
| `Arm profile "X" (mode …) not found` | The mapped title or ID does not exist. Use one of the profiles listed in the same message. |
| `Device list failed` | The console did not return its devices. Accessories are kept, and the plugin tries again at the next resync (`refreshInterval`). |
| `… is missing from the console's device list` | The console answered without this device. Its accessory is kept, and removed if this lasts an hour. Normal if you removed the device from Protect. |
| `rate limited, retrying` (debug) | Normal during startup bursts; handled automatically. |
| `stopping a siren from HomeKit is off (sirenSwitchCanStop)` | Expected: a siren switch can start a siren, not stop it. Disarm the alarm or use the Protect app, or set `sirenSwitchCanStop`. |
| `switching a relay output from HomeKit is off (relayOutputsControl)` | Expected: relay outputs are read-only by default. Use the Protect app, or set `relayOutputsControl`. |
| `disarming from a switch is off (profileSwitchesDisarm)` | Expected: disarm with the security system, or set `profileSwitchesDisarm`. |
| `"panicWebhookId" must be the ID…: panic button disabled` | Paste only the trigger ID, not the whole webhook URL. |
| `no siren on the console and no "panicWebhookId" set` | The panic button has nothing to trigger: add a siren, or set `panicWebhookId`. |
| `"refreshInterval"` or `"momentaryResetSeconds" must be a number of seconds…` | The value is invalid, too low or too high, so the default is used. Correct it in the settings. |
| `<device>: offline`, `low battery` or `tampering detected` | Device health: check that device in Protect. Logged once per change; turn it off with `deviceHealth`. |
| `websocket down (…), retrying in N s` | Console rebooting or unreachable. The plugin reconnects automatically. |

**Only "Off" is available in the Home app.** No profile is mapped to Away, Home or Night: check the `Security system modes:` log line and the mapping. If you changed the mapping, the Home app may keep the old list of modes in cache. Remove the security system accessory (Homebridge UI → Settings → Remove single cached accessory), restart, then add it to its room again.

**The security system shows "No Response".** The plugin has not been able to read the alarm since it started, so it does not guess. Check the log for one of the errors above; the state appears as soon as the console answers.

**The alarm never shows "Triggered".** Check in Protect that the armed profile has triggers. A profile without triggers can be armed but never trips. Camera triggers need person detection.

**Reporting a bug:** enable `debug`, reproduce, and attach the relevant log lines to an [issue](https://github.com/Mangadonf/homebridge-unifi-protect-alarm/issues). Remove your API key, IP addresses and device names first.

## FAQ

**Does it work remotely?** Yes, through Apple Home with a home hub. The plugin itself only talks to the console on your local network.

**Why not just use homebridge-unifi-protect?** You should, for everything it supports. This plugin is meant to run alongside it, and only covers the alarm side (Alarm Security arm profiles and SuperLink alarm accessories).

**Was this written by AI?** Largely, yes: it was vibe-coded with Claude and tested on a real UniFi installation. See the note at the top of this page.

**Do I need a UniFi account or cloud access?** No. Only a local API key.

**Can I use my older cameras (G3, without person detection) as triggers?** Not directly: Protect only offers smart-detection cameras as alarm triggers. Options include an AI Port in front of older cameras, newer cameras, or SuperLink motion and entry sensors.

**Is this a certified alarm system?** No. See the [Disclaimer](#disclaimer).

**Can I use it with Protect before 7.4?** Partially, with `alarmBackend: "legacy"`. This uses an undocumented API and requires a local Super Admin account without MFA, which is a weaker setup. Prefer updating Protect.

## Known limitations

- PIN-protected profiles are untested. If the console requires the PIN to arm through the API, the action fails and is logged.
- Smoke and CO arrive as events. An alarm shows in Home until Protect says that it is over, however long it lasts. If the connection to the console was cut during the alarm, its end may be lost: the state then returns to normal once the sensor no longer reports the alarm, or after an hour if it never did. An alarm that is going on when Homebridge starts is shown too. If it began while Homebridge was stopped or the connection was cut, it is shown as smoke, because the sensor does not say whether it is smoke or CO.
- SuperLink door and window (Entry) sensors, the Environmental sensor with its leak detection, and the SuperLink siren are validated on real hardware. Motion, Glass Break and Smoke / CO sensors, PoE sirens, relays and the Alarm Hub are not yet: they follow the official Protect API documentation (and the field rules of the `uiprotect` library used by Home Assistant).
- A smoke detector always gets a CO service: the API does not say whether a given detector measures CO.
- Detector faults are cleared when Protect ends the fault event; if it never does, the fault stays until Homebridge restarts.
- The panic button and the siren test have not been validated on real hardware yet, and the Alarm Manager webhook trigger has not been tested from this plugin.
- Presses of a key fob or of an Action Button cannot trigger a HomeKit automation directly: use the resulting alarm state instead.
- There is no keypad support: the official API does not expose keypads.

## Security

- **Least data:** the plugin connects only to the console you configure and sends nothing anywhere else. No telemetry.
- **Credentials:** the API key stays in your Homebridge `config.json` and is never logged.
- **Transport:** HTTPS and WSS only, with [certificate pinning](#step-4-secure-the-connection-recommended). Response sizes are capped and identifiers are URL-encoded.
- **Supply chain:**
  - one runtime dependency (`ws`), with an exact version locked in `package-lock.json`;
  - install scripts are disabled;
  - releases are built by GitHub Actions through **npm trusted publishing** (OIDC, no stored token) with **signed provenance**, then **staged**: npm scans them for malware and the maintainer approves each one with 2FA;
  - every GitHub Action is pinned to a commit SHA, workflows use least-privilege permissions, and CodeQL, Dependabot, dependency review and OpenSSF Scorecard run continuously.
- **Verify what you install:**
  ```bash
  npm audit signatures
  ```
  The npm page of each version also shows a **Provenance** section that links to the exact commit and workflow run that built it.

To report a vulnerability, see [SECURITY.md](SECURITY.md). Do not open a public issue.

## Development

```bash
git clone https://github.com/Mangadonf/homebridge-unifi-protect-alarm.git
cd homebridge-unifi-protect-alarm
npm ci
npm test
```

To try local changes in Homebridge, run `npm pack`, then `npm install ./homebridge-unifi-protect-alarm-<version>.tgz` in your Homebridge storage directory.

Pull requests are welcome. Please include tests for behaviour changes.

**Releasing (maintainer):**
1. Bump `version` in `package.json` and update `CHANGELOG.md`.
2. Create a GitHub release with a `v<version>` tag; mark versions such as `1.0.0-beta.2` as pre-releases.
3. Approve the run in the `npm` environment. The **Publish** workflow checks the tag, runs the tests and **stages** the package on npm under the `latest` tag, or the `beta` tag for a pre-release.
4. After npm's automated malware scan, approve the staged version with 2FA on npmjs.com (or `npm stage approve`).

See [CHANGELOG.md](CHANGELOG.md) for the release history.

## Credits

- [homebridge-unifi-protect](https://github.com/hjdhjd/homebridge-unifi-protect) by [@hjdhjd](https://github.com/hjdhjd): the reference UniFi Protect plugin, and the one to use for cameras and doorbells.
- [Homebridge](https://homebridge.io) and its community.
- Code, tests and documentation written with [Claude](https://claude.ai) by Anthropic; designed, tested and maintained by [Mangadonf](https://github.com/Mangadonf).

## Disclaimer

This is an independent project, not affiliated with or endorsed by Ubiquiti Inc. or Apple Inc. UniFi and UniFi Protect are trademarks of Ubiquiti Inc.; HomeKit and Apple Home are trademarks of Apple Inc.

This software is provided "as is", without warranty of any kind (see [LICENSE](LICENSE)). It is **not** a certified intrusion alarm system and must not be your only means of protecting people or property. Always keep UniFi Protect's own notifications enabled.

## License

[MIT](LICENSE) © 2026 Antonio Freitas (Mangadonf)
