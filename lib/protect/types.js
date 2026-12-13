"use strict";
/*
 * Shapes of the UniFi Protect Integration API (public API, Protect 7.4+).
 * Only the fields this plugin reads are modelled; everything is optional
 * because websocket "update" frames carry partial objects.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.metaValue = metaValue;
exports.armProfileFields = armProfileFields;
exports.normaliseArmProfile = normaliseArmProfile;
/** Pull a value out of a `{text: ...}` / `{number: ...}` metadata envelope. */
function metaValue(meta, key) {
    const raw = meta?.[key];
    if (raw && typeof raw === 'object') {
        const obj = raw;
        return obj.text ?? obj.number;
    }
    return raw;
}
const PROFILE_KEYS = [
    ['id', ['id']],
    ['title', ['title']],
    ['state', ['state']],
    ['activationDelay', ['activation_delay', 'activationDelay']],
    ['deactivationDelay', ['deactivation_delay', 'deactivationDelay']],
    ['stateSetAt', ['state_set_at', 'stateSetAt']],
    ['statePromotionDueAt', ['state_promotion_due_at', 'statePromotionDueAt']],
    ['activeBreachId', ['active_breach_id', 'activeBreachId']],
    ['hasPin', ['has_pin', 'hasPin']],
];
/** Only the arm-profile fields present in `raw` (websocket updates are partial). */
function armProfileFields(raw) {
    const out = {};
    for (const [field, keys] of PROFILE_KEYS) {
        for (const k of keys) {
            if (raw[k] !== undefined) {
                out[field] = raw[k];
                break;
            }
        }
    }
    return out;
}
function normaliseArmProfile(raw, base) {
    const merged = { ...(base ?? {}), ...armProfileFields(raw) };
    if (typeof merged.id !== 'string' || typeof merged.state !== 'string') {
        return undefined;
    }
    return { ...merged, id: merged.id, state: merged.state, title: typeof merged.title === 'string' ? merged.title : merged.id };
}
