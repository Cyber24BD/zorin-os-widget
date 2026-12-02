export const FLAG_KEYS = Object.freeze(['enabled', 'visible', 'paused', 'locked']);

export function defaultFlags() {
    return {
        enabled: true,
        visible: true,
        paused: false,
        locked: false,
    };
}

export function normalizeFlags(raw, base = defaultFlags()) {
    const flags = { ...base };
    if (!raw || typeof raw !== 'object')
        return flags;
    for (const key of FLAG_KEYS) {
        if (typeof raw[key] === 'boolean')
            flags[key] = raw[key];
    }
    return flags;
}

export function isActive(flags) {
    return Boolean(flags && flags.enabled && !flags.paused);
}

export function shouldRefresh(flags) {
    return isActive(flags) && Boolean(flags.visible);
}

export function transitionNeedsActor(flags) {
    return Boolean(flags && flags.enabled);
}
