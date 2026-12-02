import Gio from 'gi://Gio';

export const NETWORK_USAGE_FILE = 'network-usage.json';
export const NETWORK_USAGE_VERSION = 1;

const BOOT_ID_PATH = '/proc/sys/kernel/random/boot_id';
const ROUTE_PATH = '/proc/net/route';
const NETDEV_PATH = '/proc/net/dev';
const GAP_LIMIT_MS = 5 * 60 * 1000;
const FLUSH_INTERVAL_MS = 30 * 1000;
const MAX_HISTORY_DAYS = 90;
const MAX_HISTORY_MONTHS = 24;
const MAX_INTERFACE_RECORDS = 8;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_KEY = /^\d{4}-\d{2}$/;
const IFACE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,31}$/;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function counter() {
    return { rx: 0, tx: 0 };
}

function number(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? Math.round(value) : 0;
}

function normalizeCounter(raw) {
    return isObject(raw)
        ? { rx: number(raw.rx), tx: number(raw.tx) }
        : counter();
}

function pad(value) {
    return String(value).padStart(2, '0');
}

export function localDayKey(date = new Date()) {
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}

export function localMonthKey(date = new Date()) {
    return date.getFullYear() + '-' + pad(date.getMonth() + 1);
}

export function parseDefaultRoute(text) {
    if (typeof text !== 'string')
        return null;
    let best = null;
    for (const line of text.split('\n').slice(1)) {
        const fields = line.trim().split(/\s+/);
        if (fields.length < 8)
            continue;
        const [iface, destination, , flags, , , metric, mask] = fields;
        if (destination !== '00000000' || mask !== '00000000')
            continue;
        const numericFlags = Number.parseInt(flags, 16);
        if (!(numericFlags & 0x2))
            continue;
        if (!IFACE_NAME.test(iface))
            continue;
        const numericMetric = Number(metric);
        if (!best || numericMetric < best.metric)
            best = { iface, metric: Number.isFinite(numericMetric) ? numericMetric : Infinity };
    }
    return best?.iface ?? null;
}

export function parseNetDev(text, iface) {
    if (typeof text !== 'string' || !IFACE_NAME.test(iface))
        return null;
    for (const line of text.split('\n')) {
        const match = /^\s*([^:]+):\s*(.*)$/.exec(line);
        if (!match || match[1].trim() !== iface)
            continue;
        const fields = match[2].trim().split(/\s+/).map(Number);
        if (fields.length < 16 || fields.some(value => !Number.isFinite(value) || value < 0))
            return null;
        return { rxBytes: fields[0], txBytes: fields[8] };
    }
    return null;
}

export function defaultNetworkUsage(now = Date.now()) {
    const date = new Date(now);
    const dayKey = localDayKey(date);
    const monthKey = localMonthKey(date);
    const days = Object.create(null);
    const months = Object.create(null);
    days[dayKey] = counter();
    months[monthKey] = counter();
    return {
        version: NETWORK_USAGE_VERSION,
        trackingSince: now,
        bootId: '',
        dayKey,
        monthKey,
        days,
        months,
        lifetime: counter(),
        interfaces: Object.create(null),
        lastIface: '',
    };
}

function pruneKeys(map, keep, limit) {
    const keys = Object.keys(map).sort();
    while (keys.length > limit) {
        const key = keys[0];
        if (key === keep) {
            keys.shift();
            continue;
        }
        delete map[key];
        keys.shift();
    }
}

export function validateNetworkUsage(data) {
    if (!isObject(data) || data.version !== NETWORK_USAGE_VERSION)
        throw new Error('network usage document has the wrong format version');
    const now = Date.now();
    const clean = {
        version: NETWORK_USAGE_VERSION,
        trackingSince: typeof data.trackingSince === 'number' &&
            Number.isFinite(data.trackingSince) && data.trackingSince > 0
            ? Math.min(Math.round(data.trackingSince), now + 86400000) : now,
        bootId: typeof data.bootId === 'string' ? data.bootId.slice(0, 128) : '',
        dayKey: typeof data.dayKey === 'string' && DAY_KEY.test(data.dayKey)
            ? data.dayKey : localDayKey(),
        monthKey: typeof data.monthKey === 'string' && MONTH_KEY.test(data.monthKey)
            ? data.monthKey : localMonthKey(),
        days: Object.create(null),
        months: Object.create(null),
        lifetime: normalizeCounter(data.lifetime),
        interfaces: Object.create(null),
        lastIface: typeof data.lastIface === 'string' && IFACE_NAME.test(data.lastIface)
            ? data.lastIface : '',
    };

    const days = isObject(data.days) ? Object.entries(data.days) : [];
    for (const [key, value] of days) {
        if (DAY_KEY.test(key) && Object.keys(clean.days).length < MAX_HISTORY_DAYS + 5)
            clean.days[key] = normalizeCounter(value);
    }
    const months = isObject(data.months) ? Object.entries(data.months) : [];
    for (const [key, value] of months) {
        if (MONTH_KEY.test(key) && Object.keys(clean.months).length < MAX_HISTORY_MONTHS + 3)
            clean.months[key] = normalizeCounter(value);
    }
    if (!clean.days[clean.dayKey])
        clean.days[clean.dayKey] = counter();
    if (!clean.months[clean.monthKey])
        clean.months[clean.monthKey] = counter();

    const interfaces = isObject(data.interfaces) ? Object.entries(data.interfaces) : [];
    const validInterfaces = [];
    for (const [iface, value] of interfaces) {
        if (!IFACE_NAME.test(iface) || !isObject(value))
            continue;
        validInterfaces.push([iface, {
            rx: number(value.rx),
            tx: number(value.tx),
            at: typeof value.at === 'number' && Number.isFinite(value.at) ? value.at : 0,
        }]);
    }
    validInterfaces.sort((a, b) => b[1].at - a[1].at);
    for (const [iface, value] of validInterfaces.slice(0, MAX_INTERFACE_RECORDS))
        clean.interfaces[iface] = value;

    pruneKeys(clean.days, clean.dayKey, MAX_HISTORY_DAYS);
    pruneKeys(clean.months, clean.monthKey, MAX_HISTORY_MONTHS);
    return clean;
}

function readTextAsync(path) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).load_contents_async(null, (file, result) => {
            try {
                const [ok, bytes] = file.load_contents_finish(result);
                if (!ok)
                    throw new Error('file read returned false');
                resolve(new TextDecoder().decode(bytes));
            } catch (error) {
                reject(error);
            }
        });
    });
}

export function formatNetworkBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0)
        return '—';
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let value = bytes;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index++;
    }
    if (index === 0)
        return Math.round(value) + ' B';
    const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
    return value.toFixed(digits) + ' ' + units[index];
}

export function formatNetworkRate(bytesPerSecond) {
    return Number.isFinite(bytesPerSecond) && bytesPerSecond >= 0
        ? formatNetworkBytes(bytesPerSecond) + '/s' : '—';
}

export function formatTrackingSince(timestamp) {
    if (!Number.isFinite(timestamp) || timestamp <= 0)
        return '—';
    const date = new Date(timestamp);
    return date.getDate() + ' ' + MONTH_NAMES[date.getMonth()] + ' ' + date.getFullYear();
}

export class NetworkUsageProvider {
    constructor({ store, diagnostics = null, now = () => Date.now(),
        readText = readTextAsync } = {}) {
        if (!store || typeof store.load !== 'function' || typeof store.save !== 'function')
            throw new Error('network usage provider needs a store');
        this._store = store;
        this._diagnostics = diagnostics;
        this._now = now;
        this._readText = readText;
        this._state = null;
        this._loadPromise = null;
        this._loaded = false;
        this._dirty = false;
        this._lastFlushAt = 0;
        this._lastSnapshot = null;
        this._lastRate = { iface: null, rxPerSec: null, txPerSec: null };
    }

    async load() {
        if (!this._loadPromise)
            this._loadPromise = this._loadDocument();
        return this._loadPromise;
    }

    async _loadDocument() {
        let status = 'fresh';
        let data = defaultNetworkUsage(this._now());
        try {
            const document = await this._store.load(NETWORK_USAGE_FILE, {
                defaults: () => defaultNetworkUsage(this._now()),
                version: NETWORK_USAGE_VERSION,
                validate: validateNetworkUsage,
            });
            data = document.data ?? defaultNetworkUsage(this._now());
            status = document.status;
        } catch (error) {
            this._diagnostics?.warn('network-usage',
                'could not load network usage; starting fresh: ' + error.message);
        }
        this._state = data;
        this._loaded = true;
        this._dirty = status !== 'ok';
        this._lastFlushAt = this._now();
        this._ensurePeriods(this._lastFlushAt);
        return status;
    }

    async collect() {
        if (!this._loaded)
            await this.load();
        const now = this._now();
        const [routeText, netText, bootText] = await Promise.all([
            this._readText(ROUTE_PATH).catch(() => null),
            this._readText(NETDEV_PATH).catch(() => null),
            this._readText(BOOT_ID_PATH).catch(() => null),
        ]);
        const iface = routeText ? parseDefaultRoute(routeText) : null;
        const bootId = typeof bootText === 'string' ? bootText.trim() : '';
        if (bootId && this._state.bootId !== bootId) {
            this._state.bootId = bootId;
            this._state.interfaces = Object.create(null);
            this._state.lastIface = '';
            this._rateReset();
            this._dirty = true;
        } else if (!this._state.bootId && bootId) {
            this._state.bootId = bootId;
            this._dirty = true;
        }

        const periodsChanged = this._ensurePeriods(now);
        const sample = iface && netText ? parseNetDev(netText, iface) : null;
        let rxPerSec = null;
        let txPerSec = null;
        if (sample) {
            const previous = this._state.interfaces[iface];
            const continuous = this._state.lastIface === iface;
            const elapsed = previous ? now - previous.at : 0;
            if (continuous && previous && elapsed > 0 && elapsed <= GAP_LIMIT_MS &&
                sample.rxBytes >= previous.rx && sample.txBytes >= previous.tx) {
                const rxDelta = sample.rxBytes - previous.rx;
                const txDelta = sample.txBytes - previous.tx;
                const seconds = elapsed / 1000;
                rxPerSec = rxDelta / seconds;
                txPerSec = txDelta / seconds;
                if (rxDelta > 0 || txDelta > 0) {
                    this._addDelta(rxDelta, txDelta);
                    this._dirty = true;
                }
            }
            this._state.interfaces[iface] = {
                rx: sample.rxBytes,
                tx: sample.txBytes,
                at: now,
            };
            this._state.lastIface = iface;
            this._trimInterfaces(iface);
        } else {
            this._state.lastIface = '';
        }
        this._lastRate = { iface, rxPerSec, txPerSec };

        let link = null;
        if (iface) {
            const text = await this._readText('/sys/class/net/' + iface + '/operstate')
                .catch(() => null);
            link = text ? String(text).trim() || null : null;
        }
        const day = this._state.days[this._state.dayKey] ?? counter();
        const month = this._state.months[this._state.monthKey] ?? counter();
        this._lastSnapshot = {
            at: now,
            iface,
            link,
            rxPerSec,
            txPerSec,
            today: { ...day },
            month: { ...month },
            lifetime: { ...this._state.lifetime },
            trackingSince: this._state.trackingSince,
            available: {
                interface: Boolean(iface),
                counters: Boolean(sample),
                usage: true,
            },
        };
        this._maybeFlush(now, periodsChanged);
        return this._lastSnapshot;
    }

    async flush() {
        if (!this._loaded || !this._dirty)
            return;
        this._lastFlushAt = this._now();
        await this._persist();
    }

    destroy() {
        if (!this._loaded)
            return;
        this._lastFlushAt = this._now();
        this._persist().catch(() => {});
    }

    _rateReset() {
        this._lastRate = { iface: null, rxPerSec: null, txPerSec: null };
    }

    _ensurePeriods(now) {
        const date = new Date(now);
        const dayKey = localDayKey(date);
        const monthKey = localMonthKey(date);
        let changed = false;
        if (this._state.dayKey !== dayKey) {
            this._state.dayKey = dayKey;
            changed = true;
        }
        if (this._state.monthKey !== monthKey) {
            this._state.monthKey = monthKey;
            changed = true;
        }
        if (!this._state.days[dayKey]) {
            this._state.days[dayKey] = counter();
            changed = true;
        }
        if (!this._state.months[monthKey]) {
            this._state.months[monthKey] = counter();
            changed = true;
        }
        if (changed) {
            pruneKeys(this._state.days, dayKey, MAX_HISTORY_DAYS);
            pruneKeys(this._state.months, monthKey, MAX_HISTORY_MONTHS);
            this._dirty = true;
        }
        return changed;
    }

    _addDelta(rx, tx) {
        const day = this._state.days[this._state.dayKey] ??
            (this._state.days[this._state.dayKey] = counter());
        const month = this._state.months[this._state.monthKey] ??
            (this._state.months[this._state.monthKey] = counter());
        day.rx += rx;
        day.tx += tx;
        month.rx += rx;
        month.tx += tx;
        this._state.lifetime.rx += rx;
        this._state.lifetime.tx += tx;
    }

    _trimInterfaces(active) {
        const entries = Object.entries(this._state.interfaces)
            .sort((a, b) => b[1].at - a[1].at);
        for (const [iface] of entries.slice(MAX_INTERFACE_RECORDS)) {
            if (iface !== active)
                delete this._state.interfaces[iface];
        }
    }

    _maybeFlush(now, force) {
        if (!this._dirty)
            return;
        if (!force && now - this._lastFlushAt < FLUSH_INTERVAL_MS)
            return;
        this._lastFlushAt = now;
        this._persist().catch(() => {});
    }

    async _persist() {
        if (!this._dirty)
            return;
        this._dirty = false;
        const data = JSON.parse(JSON.stringify(this._state));
        try {
            await this._store.save(NETWORK_USAGE_FILE, data);
        } catch (error) {
            this._dirty = true;
            this._diagnostics?.once('network-usage-save', 'warn', 'network-usage',
                'could not save network usage: ' + error.message);
        }
    }
}
