export const APPEARANCE_PRESETS = Object.freeze(['midnight', 'light', 'accent', 'transparent']);
export const INSTANCE_PRESETS = Object.freeze(['default', ...APPEARANCE_PRESETS]);
const COLOR_PATTERN = /^(#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$/;

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanColor(value, fallback = null) {
    return typeof value === 'string' && COLOR_PATTERN.test(value.trim())
        ? value.trim()
        : fallback;
}

export function normalizeAppearanceRecord(raw, fallbackPreset = 'default') {
    if (!isObject(raw))
        return { preset: fallbackPreset, overrides: {} };

    const preset = INSTANCE_PRESETS.includes(raw.preset)
        ? raw.preset
        : fallbackPreset;
    const overrides = {};
    if (isObject(raw.overrides)) {
        const backgroundColor = cleanColor(raw.overrides.backgroundColor);
        const borderColor = cleanColor(raw.overrides.borderColor);
        if (backgroundColor)
            overrides.backgroundColor = backgroundColor;
        if (borderColor)
            overrides.borderColor = borderColor;
        if (Number.isFinite(raw.overrides.borderRadius)) {
            overrides.borderRadius = Math.max(0,
                Math.min(64, Math.round(raw.overrides.borderRadius)));
        }
        if (Number.isFinite(raw.overrides.opacity)) {
            const opacity = Math.max(0.4,
                Math.min(1, Math.round(raw.overrides.opacity * 100) / 100));
            if (opacity < 1)
                overrides.opacity = opacity;
        }
    }
    return { preset, overrides };
}

export function resolveAppearancePreset(preset, globalPreset) {
    if (preset === 'default' || !INSTANCE_PRESETS.includes(preset))
        return APPEARANCE_PRESETS.includes(globalPreset) ? globalPreset : 'midnight';
    return preset;
}

export function appearanceKey(record) {
    return JSON.stringify(normalizeAppearanceRecord(record));
}
