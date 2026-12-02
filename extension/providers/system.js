import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const HWMON_ROOT = '/sys/class/hwmon';
const DISK_CACHE_US = 60 * 1_000_000;

let diskCacheAt = 0;
let diskCacheValue = null;
let diskCachePending = null;

function readTextAsync(path) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).load_contents_async(null, (file, result) => {
            try {
                const [ok, bytes] = file.load_contents_finish(result);
                if (!ok)
                    throw new Error('read returned false');
                resolve(new TextDecoder().decode(bytes));
            } catch (error) {
                reject(error);
            }
        });
    });
}

function readTextSync(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? new TextDecoder().decode(bytes) : null;
    } catch (e) {
        return null;
    }
}

function queryFilesystemAsync(path) {
    return new Promise(resolve => {
        const file = Gio.File.new_for_path(path);
        file.query_filesystem_info_async(
            'filesystem::size,filesystem::free',
            GLib.PRIORITY_DEFAULT,
            null,
            (source, result) => {
                try {
                    const info = source.query_filesystem_info_finish(result);
                    const totalBytes = info.get_attribute_uint64('filesystem::size');
                    const freeBytes = info.get_attribute_uint64('filesystem::free');
                    if (totalBytes <= 0 || totalBytes === 0xffffffffffffffff ||
                        freeBytes === 0xffffffffffffffff) {
                        resolve(null);
                        return;
                    }
                    resolve({ path, totalBytes, freeBytes });
                } catch (e) {
                    resolve(null);
                }
            });
    });
}

function queryFilesystemCached(path) {
    const now = GLib.get_monotonic_time();
    if (diskCacheAt !== 0 && now - diskCacheAt < DISK_CACHE_US)
        return Promise.resolve(diskCacheValue);
    if (diskCachePending)
        return diskCachePending;
    diskCachePending = queryFilesystemAsync(path)
        .then(value => {
            diskCacheValue = value;
            diskCacheAt = GLib.get_monotonic_time();
            return value;
        })
        .finally(() => {
            diskCachePending = null;
        });
    return diskCachePending;
}

function parseCpu(text) {
    const line = text.split('\n').find(entry => entry.startsWith('cpu '));
    if (!line)
        return null;
    const fields = line.trim().split(/\s+/).slice(1).map(Number);
    if (fields.length < 4 || fields.some(value => !Number.isFinite(value)))
        return null;
    const idle = fields[3] + (fields[4] ?? 0);
    const total = fields.reduce((sum, value) => sum + value, 0);
    return { idle, total };
}

function parseMemory(text) {
    const values = {};
    for (const line of text.split('\n')) {
        const match = /^(\w+):\s+(\d+)/.exec(line);
        if (match)
            values[match[1]] = Number(match[2]);
    }
    const total = values.MemTotal;
    const available = values.MemAvailable ??
        (values.MemFree ?? 0) + (values.Buffers ?? 0) + (values.Cached ?? 0);
    if (!Number.isFinite(total) || total <= 0)
        return null;
    return {
        totalBytes: total * 1024,
        usedBytes: Math.max(0, total - available) * 1024,
    };
}

function parseRoute(text) {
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
        const numericMetric = Number(metric);
        if (!best || numericMetric < best.metric)
            best = { iface, metric: numericMetric };
    }
    return best?.iface ?? null;
}

function parseNetDev(text, iface) {
    for (const line of text.split('\n')) {
        const match = /^\s*([^:]+):\s*(.*)$/.exec(line);
        if (!match || match[1].trim() !== iface)
            continue;
        const fields = match[2].trim().split(/\s+/).map(Number);
        if (fields.length < 16 || fields.some(value => !Number.isFinite(value)))
            return null;
        return { rxBytes: fields[0], txBytes: fields[8] };
    }
    return null;
}

function discoverSensors() {
    const sensors = [];
    let directory = null;
    try {
        directory = GLib.Dir.open(HWMON_ROOT, 0);
        let entry;
        while ((entry = directory.read_name()) !== null) {
            const base = HWMON_ROOT + '/' + entry;
            const name = (readTextSync(base + '/name') ?? entry).trim();
            try {
                const files = GLib.Dir.open(base, 0);
                let file;
                while ((file = files.read_name()) !== null) {
                    if (/^temp\d+_input$/.test(file))
                        sensors.push({ path: base + '/' + file, label: name });
                }
                files.close();
            } catch (e) {
                // A hwmon device can disappear while it is being enumerated.
            }
        }
    } catch (e) {
        // No hwmon support is a capability limitation, not a failure.
    } finally {
        if (directory) {
            try {
                directory.close();
            } catch (e) {
                // Ignore.
            }
        }
    }
    return sensors;
}

function parseTemperature(text) {
    const value = Number.parseFloat(text.trim());
    if (!Number.isFinite(value))
        return null;
    const celsius = value / 1000;
    return Number.isFinite(celsius) && celsius > 0 && celsius < 150 ? celsius : null;
}

function parseUptime(text) {
    if (!text)
        return null;
    const seconds = Number.parseFloat(text.trim().split(/\s+/)[0]);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

export class SystemProvider {
    constructor({ diagnostics = null } = {}) {
        this._diagnostics = diagnostics;
        this._sensors = discoverSensors();
        this._previousCpu = null;
        this._previousNetwork = null;
        this._previousAt = 0;
    }

    async collect() {
        const sensorReads = this._sensors.map(sensor =>
            readTextAsync(sensor.path)
                .then(parseTemperature)
                .then(celsius => celsius === null ? null : { ...sensor, celsius })
                .catch(() => null));
        const [statText, memText, routeText, netText, loadText, uptimeText,
            sensorValues, filesystem] = await Promise.all([
            readTextAsync('/proc/stat'),
            readTextAsync('/proc/meminfo').catch(() => null),
            readTextAsync('/proc/net/route').catch(() => null),
            readTextAsync('/proc/net/dev').catch(() => null),
            readTextAsync('/proc/loadavg').catch(() => null),
            readTextAsync('/proc/uptime').catch(() => null),
            Promise.all(sensorReads),
            queryFilesystemCached(GLib.get_home_dir()),
        ]);
        if (!statText)
            throw new Error('cannot read /proc/stat');

        const cpuSample = parseCpu(statText);
        if (!cpuSample)
            throw new Error('/proc/stat has no CPU totals');
        const memory = memText ? parseMemory(memText) : null;
        const now = GLib.get_monotonic_time() / 1_000_000;

        let cpuPercent = null;
        if (this._previousCpu) {
            const totalDelta = cpuSample.total - this._previousCpu.total;
            const idleDelta = cpuSample.idle - this._previousCpu.idle;
            if (totalDelta > 0)
                cpuPercent = Math.max(0, Math.min(100,
                    100 * (totalDelta - idleDelta) / totalDelta));
        }
        this._previousCpu = cpuSample;

        let network = null;
        if (routeText && netText) {
            const iface = parseRoute(routeText);
            const sample = iface ? parseNetDev(netText, iface) : null;
            if (sample) {
                network = {
                    iface,
                    rxPerSec: null,
                    txPerSec: null,
                };
                if (this._previousNetwork && this._previousNetwork.iface === iface &&
                    now > this._previousAt) {
                    const seconds = now - this._previousAt;
                    network.rxPerSec = Math.max(0,
                        (sample.rxBytes - this._previousNetwork.rxBytes) / seconds);
                    network.txPerSec = Math.max(0,
                        (sample.txBytes - this._previousNetwork.txBytes) / seconds);
                }
                this._previousNetwork = { iface, ...sample };
                this._previousAt = now;
            }
        }

        let temperature = null;
        for (const sensor of sensorValues) {
            if (sensor && (temperature === null || sensor.celsius > temperature.celsius))
                temperature = sensor;
        }

        const loadAverage = loadText ? Number.parseFloat(loadText.split(/\s+/)[0]) : null;
        const uptimeSeconds = parseUptime(uptimeText);
        let disk = null;
        if (filesystem && filesystem.totalBytes > 0) {
            const usedBytes = Math.max(0, filesystem.totalBytes - filesystem.freeBytes);
            disk = {
                path: filesystem.path,
                totalBytes: filesystem.totalBytes,
                freeBytes: filesystem.freeBytes,
                usedBytes,
                usedPercent: (100 * usedBytes) / filesystem.totalBytes,
            };
        }
        return {
            at: Date.now(),
            cpu: {
                percent: cpuPercent,
                loadAverage: Number.isFinite(loadAverage) ? loadAverage : null,
            },
            memory,
            network,
            temperature,
            disk,
            uptimeSeconds,
            available: {
                cpu: true,
                memory: Boolean(memory),
                network: Boolean(network),
                temperature: Boolean(temperature),
                disk: Boolean(disk),
                uptime: uptimeSeconds !== null,
            },
        };
    }

    destroy() {
        this._previousCpu = null;
        this._previousNetwork = null;
        this._sensors = [];
    }
}
