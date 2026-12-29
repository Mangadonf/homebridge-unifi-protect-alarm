"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AlarmController = exports.HK = void 0;
const node_events_1 = require("node:events");
const types_1 = require("./protect/types");
/** HomeKit SecuritySystemCurrentState / TargetState numeric values. */
exports.HK = {
    STAY: 0,
    AWAY: 1,
    NIGHT: 2,
    DISARMED: 3,
    TRIGGERED: 4,
};
const MODE_TO_HK = { stay: exports.HK.STAY, away: exports.HK.AWAY, night: exports.HK.NIGHT };
const HK_TO_MODE = { [exports.HK.STAY]: 'stay', [exports.HK.AWAY]: 'away', [exports.HK.NIGHT]: 'night' };
const ACTIVE_STATES = new Set(['arming', 'armed', 'breaching', 'breached']);
const KNOWN_STATES = new Set([...ACTIVE_STATES, 'disarmed']);
/**
 * Turns Alarm Manager arm profiles into the HomeKit security-system model and
 * HomeKit target-state requests into profile arm/disarm calls.
 * Emits "state" (SecurityState) whenever the computed state changes, and nothing until the arm
 * profiles have been read once: `state.known` is false until then.
 */
class AlarmController extends node_events_1.EventEmitter {
    backend;
    opts;
    profiles = new Map();
    resolved = {};
    pendingTarget;
    promotionTimer;
    pollTimer;
    fault = true;
    last;
    stopped = false;
    /** The arm profiles have been read at least once. */
    everReached = false;
    constructor(backend, opts) {
        super();
        this.backend = backend;
        this.opts = opts;
        backend.on('partial', (item) => this.applyPartial(item));
        backend.on('removed', (id) => {
            this.profiles.delete(id);
            this.recompute();
        });
        backend.on('socket', (up) => {
            if (up) {
                // Anything could have happened while we were deaf.
                void this.refresh();
            }
            this.schedulePoll();
        });
    }
    /** HomeKit target values that have a profile behind them (DISARM is always valid). */
    get validTargets() {
        const values = Object.keys(this.resolved).map((m) => MODE_TO_HK[m]);
        return [...new Set([...values, exports.HK.DISARMED])].sort();
    }
    get state() {
        return this.last ?? { known: false, current: exports.HK.DISARMED, target: exports.HK.DISARMED, triggered: false, fault: true };
    }
    get allProfiles() {
        return [...this.profiles.values()];
    }
    async start() {
        await this.refresh();
        this.backend.start();
        this.schedulePoll();
    }
    stop() {
        this.stopped = true;
        clearTimeout(this.pollTimer);
        clearTimeout(this.promotionTimer);
        this.backend.stop();
    }
    async refresh() {
        try {
            const list = await this.backend.listProfiles();
            if (!list.length) {
                // The alarm always has a profile: an empty list (console still starting) must not show as "Off".
                throw new Error('the console returned no arm profile');
            }
            const first = !this.everReached;
            this.profiles = new Map(list.map((p) => [p.id, p]));
            this.everReached = true;
            list.forEach((p) => this.checkState(p));
            if (first) {
                this.opts.log.info(`Arm profiles: ${list.map((p) => `"${p.title}" [${p.id}] = ${p.state}`).join(', ')}`);
            }
            this.resolveMapping(first);
            this.fault = false;
        }
        catch (err) {
            if (!this.fault) {
                this.opts.log.error(`Alarm Manager unreachable: ${err.message}`);
            }
            else if (!this.startupErrorLogged && !this.everReached) {
                // v0.2: a failure on the very first read used to be logged at debug level only.
                this.startupErrorLogged = true;
                this.opts.log.error(`Cannot read the arm profiles: ${err.message}. ` +
                    'On Protect 7.4+, the official API only exposes them once the alarm runs in the new ' +
                    '"Alarm Security" manager (Protect > Settings > Alarm Security), with at least one arm profile.');
            }
            else {
                this.opts.log.debug(`Alarm Manager refresh failed: ${err.message}`);
            }
            this.fault = true;
        }
        this.recompute();
    }
    schedulePoll() {
        clearTimeout(this.pollTimer);
        if (this.stopped) {
            return;
        }
        // Polling is only a safety net for the websocket.
        const delay = this.backend.socketConnected ? 60_000 : 10_000;
        this.pollTimer = setTimeout(async () => {
            await this.refresh();
            this.schedulePoll();
        }, delay);
    }
    resolveMapping(first = false) {
        const resolved = {};
        for (const mode of ['away', 'stay', 'night']) {
            const wanted = this.opts.mapping[mode]?.trim();
            if (!wanted) {
                continue;
            }
            const match = this.profiles.get(wanted) ??
                [...this.profiles.values()].find((p) => p.title.trim().toLowerCase() === wanted.toLowerCase());
            if (match) {
                resolved[mode] = match.id;
            }
            else {
                this.opts.log.warn(`Arm profile "${wanted}" (mode ${mode}) not found. Available: ${[...this.profiles.values()].map((p) => `"${p.title}" (${p.id})`).join(', ') || 'none'}`);
            }
        }
        // v0.3: modes left unmapped are matched by profile name (Protect 7.4 creates "Away" and "Night").
        const NAMES = {
            away: ['away', 'absence', 'absent', 'armed away'],
            stay: ['home', 'stay', 'domicile', 'maison', 'present', 'présent'],
            night: ['night', 'nuit', 'sleep'],
        };
        const used = new Set(Object.values(resolved));
        for (const mode of ['away', 'stay', 'night']) {
            if (resolved[mode] || this.opts.mapping[mode]?.trim()) {
                continue;
            }
            const match = [...this.profiles.values()].find((p) => !used.has(p.id) && NAMES[mode].includes(p.title.trim().toLowerCase()));
            if (match) {
                resolved[mode] = match.id;
                used.add(match.id);
            }
        }
        // With a single profile and no mapping, use it for Away.
        if (!Object.keys(resolved).length && this.profiles.size === 1) {
            resolved.away = [...this.profiles.keys()][0];
        }
        const changed = JSON.stringify(resolved) !== JSON.stringify(this.resolved);
        this.resolved = resolved;
        if (changed || first) {
            this.emit('validTargets', this.validTargets);
        }
    }
    modeOf(profile) {
        for (const [mode, id] of Object.entries(this.resolved)) {
            if (id === profile.id) {
                return mode;
            }
        }
        return this.opts.unmappedMode;
    }
    applyProfile(profile) {
        this.profiles.set(profile.id, profile);
        this.fault = false;
        this.recompute();
    }
    /** v0.2: the 7.4 API docs don't list the state values; log any we don't know, once each. */
    checkState(profile) {
        this.seenUnknown = this.seenUnknown ?? new Set();
        if (!KNOWN_STATES.has(profile.state) && !this.seenUnknown.has(profile.state)) {
            this.seenUnknown.add(profile.state);
            this.opts.log.warn(`Arm profile "${profile.title}" reports an unknown state "${profile.state}" ` +
                '(treated as disarmed). Please report it with the debug log.');
        }
    }
    applyPartial(item) {
        if (!this.everReached) {
            // One profile says nothing about the others: read them all first.
            void this.refresh();
            return;
        }
        const id = item.id;
        const known = this.profiles.get(id);
        const merged = (0, types_1.normaliseArmProfile)(item, known);
        if (!merged) {
            // Partial update for a profile we don't know yet: fetch everything.
            void this.refresh();
            return;
        }
        const isNew = !known;
        this.checkState(merged);
        this.profiles.set(id, merged);
        if (isNew) {
            this.resolveMapping();
        }
        this.recompute();
    }
    recompute() {
        if (!this.everReached) {
            return;
        }
        this.emitProfiles();
        const next = { known: true, ...this.compute() };
        this.schedulePromotion();
        const prev = this.last;
        this.last = next;
        if (!prev ||
            prev.current !== next.current ||
            prev.target !== next.target ||
            prev.fault !== next.fault ||
            prev.triggered !== next.triggered) {
            this.emit('state', next);
        }
    }
    compute() {
        const fault = this.fault;
        const active = [...this.profiles.values()].filter((p) => ACTIVE_STATES.has(p.state));
        // Mapped profiles win over unmapped ones when several are active.
        const rank = (p) => (Object.values(this.resolved).includes(p.id) ? 0 : 1);
        active.sort((a, b) => rank(a) - rank(b));
        const breached = active.find((p) => p.state === 'breached' || (this.opts.triggerOnEntryDelay && p.state === 'breaching'));
        if (breached) {
            this.pendingTarget = undefined;
            const t = MODE_TO_HK[this.modeOf(breached)];
            return { current: exports.HK.TRIGGERED, target: t, triggered: true, fault, profileTitle: breached.title };
        }
        // "breaching" = entry delay running: the system is still armed.
        const armed = active.find((p) => p.state === 'armed' || p.state === 'breaching');
        if (armed) {
            const v = MODE_TO_HK[this.modeOf(armed)];
            const target = this.pending() ?? v;
            if (target === v) {
                this.pendingTarget = undefined;
            }
            return { current: v, target, triggered: false, fault, profileTitle: armed.title };
        }
        const arming = active.find((p) => p.state === 'arming');
        if (arming) {
            // Current stays "disarmed" while target is the mode: Home shows "Arming…".
            const v = MODE_TO_HK[this.modeOf(arming)];
            this.pendingTarget = undefined;
            return { current: exports.HK.DISARMED, target: v, triggered: false, fault, profileTitle: arming.title };
        }
        const target = this.pending() ?? exports.HK.DISARMED;
        if (target === exports.HK.DISARMED) {
            this.pendingTarget = undefined;
        }
        return { current: exports.HK.DISARMED, target, triggered: false, fault };
    }
    pending() {
        if (this.pendingTarget && this.pendingTarget.until > Date.now()) {
            return this.pendingTarget.value;
        }
        this.pendingTarget = undefined;
        return undefined;
    }
    /** When an exit delay ends, make sure we see "armed" even if the push is lost. */
    schedulePromotion() {
        clearTimeout(this.promotionTimer);
        if (this.stopped) {
            return;
        }
        let due;
        for (const p of this.profiles.values()) {
            if (p.state !== 'arming') {
                continue;
            }
            let at = p.statePromotionDueAt ? Date.parse(p.statePromotionDueAt) : NaN;
            if (Number.isNaN(at) && p.stateSetAt && p.activationDelay) {
                at = Date.parse(p.stateSetAt) + p.activationDelay * 1000;
            }
            if (!Number.isNaN(at)) {
                due = due === undefined ? at : Math.min(due, at);
            }
        }
        if (due === undefined) {
            return;
        }
        const delay = Math.max(due - Date.now() + 2_000, 5_000);
        this.promotionTimer = setTimeout(() => void this.refresh(), delay);
    }
    /** Apply a HomeKit SecuritySystemTargetState request. */
    async setTarget(target) {
        if (!this.everReached) {
            throw new Error('the arm profiles have not been read yet (console unreachable?)');
        }
        const active = [...this.profiles.values()].filter((p) => ACTIVE_STATES.has(p.state));
        if (target === exports.HK.DISARMED) {
            this.pendingTarget = { value: exports.HK.DISARMED, until: Date.now() + 15_000 };
            for (const p of active) {
                this.opts.log.info(`Disarming "${p.title}"`);
                const res = await this.backend.disarm(p.id);
                this.applyProfile(res ?? { ...p, state: 'disarmed' });
            }
            this.recompute();
            return;
        }
        const mode = HK_TO_MODE[target];
        const profileId = mode ? this.resolved[mode] : undefined;
        const profile = profileId ? this.profiles.get(profileId) : undefined;
        if (!mode || !profile) {
            throw new Error(`no arm profile configured for HomeKit mode ${mode ?? target}`);
        }
        this.pendingTarget = { value: target, until: Date.now() + 15_000 };
        // Only one mode at a time: drop any other active profile first.
        for (const p of active) {
            if (p.id !== profile.id) {
                this.opts.log.info(`Disarming "${p.title}" before arming "${profile.title}"`);
                const res = await this.backend.disarm(p.id);
                this.applyProfile(res ?? { ...p, state: 'disarmed' });
            }
        }
        if (!ACTIVE_STATES.has(profile.state)) {
            this.opts.log.info(`Arming "${profile.title}" (${mode})`);
            const res = await this.backend.arm(profile.id);
            this.applyProfile(res ?? { ...profile, state: 'arming' });
        }
        else {
            this.recompute();
        }
    }
    /** Emits "profiles" (ArmProfile[]) when a profile is added, removed, renamed or changes state. */
    emitProfiles() {
        const key = JSON.stringify(this.allProfiles.map((p) => [p.id, p.title, p.state]));
        if (key !== this.profilesKey) {
            this.profilesKey = key;
            this.emit('profiles', this.allProfiles);
        }
    }
    /** True when the profile is arming, armed or in alarm. */
    isActive(profile) {
        return !!profile && ACTIVE_STATES.has(profile.state);
    }
    /** Arm one profile directly (profile switches), leaving the others as they are. */
    async armProfile(id) {
        const profile = this.profiles.get(id);
        if (!profile) {
            throw new Error(`unknown arm profile ${id}`);
        }
        if (ACTIVE_STATES.has(profile.state)) {
            return;
        }
        this.opts.log.info(`Arming "${profile.title}" (profile switch)`);
        const res = await this.backend.arm(id);
        this.applyProfile(res ?? { ...profile, state: 'arming' });
    }
    /** Disarm one profile directly (profile switches). */
    async disarmProfile(id) {
        const profile = this.profiles.get(id);
        if (!profile) {
            throw new Error(`unknown arm profile ${id}`);
        }
        if (!ACTIVE_STATES.has(profile.state)) {
            return;
        }
        this.opts.log.info(`Disarming "${profile.title}" (profile switch)`);
        const res = await this.backend.disarm(id);
        this.applyProfile(res ?? { ...profile, state: 'disarmed' });
    }
    /** Drop the optimistic target after a failed request. */
    clearPending() {
        this.pendingTarget = undefined;
        this.recompute();
    }
}
exports.AlarmController = AlarmController;
