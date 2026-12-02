import { defaultFlags, normalizeFlags } from './lifecycle.js';
import { normalizeAppearanceRecord } from './appearance.js';

export const DOCUMENT_VERSION = 1;

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
}

export function defaultInstances() {
    return { version: DOCUMENT_VERSION, instances: [] };
}

export function defaultLayout() {
    return { version: DOCUMENT_VERSION, layout: {} };
}

export function defaultAppearance() {
    return { version: DOCUMENT_VERSION, appearance: {} };
}

export function validateInstances(data, diagnostics = null) {
    if (!isObject(data) || data.version !== DOCUMENT_VERSION)
        throw new Error('instances document has the wrong format version');
    if (!Array.isArray(data.instances))
        throw new Error('instances document is missing its instances array');

    const clean = [];
    const seen = new Set();
    let rejected = 0;
    for (const raw of data.instances) {
        if (!isObject(raw) || typeof raw.id !== 'string' || raw.id.length === 0 ||
            typeof raw.type !== 'string' || raw.type.length === 0 ||
            seen.has(raw.id)) {
            rejected++;
            continue;
        }
        seen.add(raw.id);
        clean.push({
            id: raw.id,
            type: raw.type,
            definitionVersion: Number.isInteger(raw.definitionVersion) && raw.definitionVersion > 0
                ? raw.definitionVersion : 1,
            flags: normalizeFlags(raw.flags, defaultFlags()),
            settings: isObject(raw.settings) ? raw.settings : {},
            refresh: isObject(raw.refresh) ? raw.refresh : {},
        });
    }
    if (rejected > 0 && diagnostics)
        diagnostics.warn('storage', 'ignored ' + rejected + ' invalid widget instance record(s)');
    return { version: DOCUMENT_VERSION, instances: clean };
}

export function validateLayout(data, diagnostics = null) {
    if (!isObject(data) || data.version !== DOCUMENT_VERSION)
        throw new Error('layout document has the wrong format version');
    if (!isObject(data.layout))
        throw new Error('layout document is missing its layout object');

    const clean = {};
    let rejected = 0;
    for (const [id, raw] of Object.entries(data.layout)) {
        if (!isObject(raw) || !isNumber(raw.x) || !isNumber(raw.y) ||
            !isNumber(raw.width) || !isNumber(raw.height) ||
            raw.width <= 0 || raw.height <= 0) {
            rejected++;
            continue;
        }
        clean[id] = {
            x: Math.round(raw.x),
            y: Math.round(raw.y),
            width: Math.round(raw.width),
            height: Math.round(raw.height),
            monitor: Number.isInteger(raw.monitor) && raw.monitor >= 0 ? raw.monitor : 0,
        };
    }
    if (rejected > 0 && diagnostics)
        diagnostics.warn('storage', 'ignored ' + rejected + ' invalid layout record(s)');
    return { version: DOCUMENT_VERSION, layout: clean };
}

export function validateAppearance(data, diagnostics = null) {
    if (!isObject(data) || data.version !== DOCUMENT_VERSION)
        throw new Error('appearance document has the wrong format version');
    if (!isObject(data.appearance))
        throw new Error('appearance document is missing its appearance object');

    const clean = {};
    let rejected = 0;
    for (const [id, raw] of Object.entries(data.appearance)) {
        if (!isObject(raw)) {
            rejected++;
            continue;
        }
        clean[id] = normalizeAppearanceRecord(raw);
    }
    if (rejected > 0 && diagnostics)
        diagnostics.warn('storage', 'ignored ' + rejected + ' invalid appearance record(s)');
    return { version: DOCUMENT_VERSION, appearance: clean };
}
