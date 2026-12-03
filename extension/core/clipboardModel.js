const HISTORY_VERSION = 1;
const DEFAULT_MAX_ENTRIES = 30;
const MIN_MAX_ENTRIES = 5;
const MAX_MAX_ENTRIES = 100;
const MAX_TEXT_LENGTH = 20000;

export function normalizeMaxEntries(value) {
    if (!Number.isFinite(value))
        return DEFAULT_MAX_ENTRIES;
    return Math.max(MIN_MAX_ENTRIES,
        Math.min(MAX_MAX_ENTRIES, Math.round(value)));
}

export function normalizeText(value) {
    if (typeof value !== 'string')
        return null;
    const text = value.replace(/\u0000/g, '');
    if (text.length === 0 || text.length > MAX_TEXT_LENGTH)
        return null;
    if (text.trim().length === 0)
        return null;
    return text;
}

export function addEntry(entries, value, options = {}) {
    const text = normalizeText(value);
    if (!text)
        return entries;
    const maxEntries = normalizeMaxEntries(options.maxEntries);
    const copiedAt = Number.isFinite(options.now) ? options.now : Date.now();
    const next = entries.filter(entry => entry.text !== text);
    next.unshift({ text, copiedAt });
    return next.slice(0, maxEntries);
}

export function removeEntry(entries, value) {
    const text = normalizeText(value);
    if (!text)
        return entries;
    return entries.filter(entry => entry.text !== text);
}

export function updateEntry(entries, oldValue, newValue, options = {}) {
    const oldText = normalizeText(oldValue);
    const nextText = normalizeText(newValue);
    if (!oldText || !nextText)
        return entries;
    const index = entries.findIndex(entry => entry.text === oldText);
    if (index < 0)
        return entries;
    const copiedAt = Number.isFinite(options.now) ? options.now : Date.now();
    const next = entries.filter(entry => entry.text !== oldText && entry.text !== nextText);
    next.unshift({ text: nextText, copiedAt });
    const maxEntries = normalizeMaxEntries(options.maxEntries);
    return next.slice(0, maxEntries);
}

export function filterEntries(entries, query) {
    const needle = typeof query === 'string' ? query.trim().toLocaleLowerCase() : '';
    if (needle.length === 0)
        return entries;
    return entries.filter(entry => entry.text.toLocaleLowerCase().includes(needle));
}

export function parseHistory(raw, options = {}) {
    if (!raw || typeof raw !== 'object' || raw.version !== HISTORY_VERSION ||
        !Array.isArray(raw.entries))
        return [];

    const maxEntries = normalizeMaxEntries(options.maxEntries);
    const entries = [];
    const seen = new Set();
    for (const item of raw.entries) {
        if (!item || typeof item !== 'object')
            continue;
        const text = normalizeText(item.text);
        if (!text || seen.has(text))
            continue;
        seen.add(text);
        const copiedAt = Number.isFinite(item.copiedAt) ? item.copiedAt : 0;
        entries.push({ text, copiedAt });
    }
    entries.sort((a, b) => b.copiedAt - a.copiedAt);
    return entries.slice(0, maxEntries);
}

export function serializeHistory(entries) {
    return {
        version: HISTORY_VERSION,
        entries: entries.map(entry => ({
            text: entry.text,
            copiedAt: entry.copiedAt,
        })),
    };
}

export function previewText(value, limit = 220) {
    if (typeof value !== 'string')
        return '';
    const preview = value.replace(/\s+/g, ' ').trim();
    if (preview.length <= limit)
        return preview;
    return preview.slice(0, Math.max(0, limit - 1)) + '…';
}

export function lineSummary(value) {
    if (typeof value !== 'string' || value.length === 0)
        return '';
    const lines = value.split('\n').length;
    return lines === 1 ? '1 line' : lines + ' lines';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function relativeTime(timestamp, now = Date.now()) {
    if (!Number.isFinite(timestamp) || timestamp <= 0)
        return 'Earlier';
    const elapsed = Math.max(0, now - timestamp);
    const minutes = Math.floor(elapsed / 60000);
    if (minutes < 1)
        return 'Just now';
    if (minutes < 60)
        return minutes + 'm ago';
    const hours = Math.floor(minutes / 60);
    if (hours < 24)
        return hours + 'h ago';
    const days = Math.floor(hours / 24);
    if (days < 7)
        return days + 'd ago';
    const date = new Date(timestamp);
    const label = MONTHS[date.getMonth()] + ' ' + date.getDate();
    if (date.getFullYear() !== new Date(now).getFullYear())
        return label + ', ' + date.getFullYear();
    return label;
}

export const CLIPBOARD_LIMITS = Object.freeze({
    DEFAULT_MAX_ENTRIES,
    MIN_MAX_ENTRIES,
    MAX_MAX_ENTRIES,
    MAX_TEXT_LENGTH,
});
