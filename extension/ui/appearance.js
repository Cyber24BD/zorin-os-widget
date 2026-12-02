import { APPEARANCE_PRESETS, resolveAppearancePreset } from '../core/appearance.js';

const PRESET_CLASS_PREFIX = 'zorin-widgets-preset-';

export function applyFrameAppearance(actor, record, globalPreset) {
    if (!actor)
        return;
    for (const preset of APPEARANCE_PRESETS)
        actor.remove_style_class_name(PRESET_CLASS_PREFIX + preset);
    const resolved = resolveAppearancePreset(record?.preset, globalPreset);
    actor.add_style_class_name(PRESET_CLASS_PREFIX + resolved);

    const declarations = [];
    const overrides = record?.overrides ?? {};
    if (overrides.backgroundColor)
        declarations.push('background-color: ' + overrides.backgroundColor + ';');
    if (overrides.borderColor)
        declarations.push('border-color: ' + overrides.borderColor + ';');
    if (Number.isFinite(overrides.borderRadius))
        declarations.push('border-radius: ' + overrides.borderRadius + 'px;');
    actor.set_style(declarations.join(' '));

    const opacity = Number.isFinite(overrides.opacity) ? overrides.opacity : 1;
    actor.set_opacity(Math.round(255 * opacity));
}

export function appearanceClassFor(record, globalPreset) {
    return PRESET_CLASS_PREFIX + resolveAppearancePreset(record?.preset, globalPreset);
}
