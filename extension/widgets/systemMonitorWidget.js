import Clutter from 'gi://Clutter';
import St from 'gi://St';

const DEFAULT_SETTINGS = Object.freeze({
    showCpu: true,
    showMemory: true,
    showNetwork: true,
    showDisk: false,
    showLoad: false,
    showUptime: false,
    showTemperature: true,
    showTitle: true,
    compact: false,
});

function validateSettings(raw) {
    const settings = { ...DEFAULT_SETTINGS };
    if (raw && typeof raw === 'object') {
        for (const key of Object.keys(DEFAULT_SETTINGS)) {
            if (typeof raw[key] === 'boolean')
                settings[key] = raw[key];
        }
    }
    return settings;
}

function formatRate(bytesPerSecond) {
    if (!Number.isFinite(bytesPerSecond))
        return '—';
    const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
    let value = bytesPerSecond;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index++;
    }
    return (index === 0 ? Math.round(value) : value.toFixed(1)) + ' ' + units[index];
}

function formatGiB(bytes) {
    if (!Number.isFinite(bytes))
        return '—';
    return (bytes / (1024 ** 3)).toFixed(1) + ' GiB';
}

function formatUptime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0)
        return '—';
    const total = Math.floor(seconds);
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    if (days > 0)
        return days + 'd ' + hours + 'h';
    if (hours > 0)
        return hours + 'h ' + minutes + 'm';
    return minutes + 'm';
}

class SystemMonitorView {
    constructor({ settings, diagnostics, scheduler }) {
        this._diagnostics = diagnostics;
        this._scheduler = scheduler;
        this._settings = validateSettings(settings);
        this._running = false;
        this._destroyed = false;
        this._unsubscribe = null;

        this.actor = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            y_expand: true,
            style_class: 'zorin-widgets-system-content',
        });
        this._title = new St.Label({
            text: 'SYSTEM',
            style_class: 'zorin-widgets-system-title',
            x_align: Clutter.ActorAlign.START,
        });
        this.actor.add_child(this._title);

        this._rows = {
            cpu: this._addRow('CPU'),
            memory: this._addRow('Memory'),
            network: this._addRow('Network'),
            disk: this._addRow('Disk'),
            load: this._addRow('Load 1m'),
            uptime: this._addRow('Uptime'),
            temperature: this._addRow('Temp'),
        };
        this._applySettings();
        this._showEmpty();
    }

    get running() {
        return this._running;
    }

    start() {
        if (this._running || this._destroyed)
            return;
        if (!this._scheduler) {
            this._diagnostics?.warn('system', 'shared scheduler is unavailable');
            this._showEmpty();
            return;
        }
        try {
            this._running = true;
            this._unsubscribe = this._scheduler.subscribe('system', data => this._render(data));
        } catch (error) {
            this._running = false;
            this._unsubscribe = null;
            this._diagnostics?.error('system', 'could not subscribe to system data', error);
            this._showEmpty();
        }
    }

    stop() {
        this._running = false;
        if (this._unsubscribe) {
            try {
                this._unsubscribe();
            } catch (error) {
                this._diagnostics?.warn('system', 'could not stop system subscription: ' + error.message);
            }
        }
        this._unsubscribe = null;
    }

    setSettings(raw) {
        if (this._destroyed)
            return;
        this._settings = validateSettings(raw);
        this._applySettings();
    }

    destroy() {
        if (this._destroyed)
            return;
        this.stop();
        this._destroyed = true;
        if (this.actor) {
            this.actor.destroy();
            this.actor = null;
        }
        this._rows = null;
        this._title = null;
    }

    _addRow(labelText) {
        const row = new St.BoxLayout({
            x_expand: true,
            style_class: 'zorin-widgets-metric-row',
        });
        const label = new St.Label({
            text: labelText,
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            style_class: 'zorin-widgets-metric-label',
        });
        const value = new St.Label({
            text: '—',
            x_align: Clutter.ActorAlign.END,
            style_class: 'zorin-widgets-metric-value',
        });
        row.add_child(label);
        row.add_child(value);
        this.actor.add_child(row);
        return { row, label, value };
    }

    _applySettings() {
        if (!this._rows)
            return;
        this._title.visible = this._settings.showTitle;
        this._rows.cpu.row.visible = this._settings.showCpu;
        this._rows.memory.row.visible = this._settings.showMemory;
        this._rows.network.row.visible = this._settings.showNetwork;
        this._rows.disk.row.visible = this._settings.showDisk;
        this._rows.load.row.visible = this._settings.showLoad;
        this._rows.uptime.row.visible = this._settings.showUptime;
        this._rows.temperature.row.visible = this._settings.showTemperature;
        if (this._settings.compact)
            this.actor.add_style_class_name('zorin-widgets-compact');
        else
            this.actor.remove_style_class_name('zorin-widgets-compact');
    }

    _showEmpty() {
        if (!this._rows)
            return;
        this._rows.cpu.value.text = '—';
        this._rows.memory.value.text = '—';
        this._rows.network.value.text = '—';
        this._rows.disk.value.text = '—';
        this._rows.load.value.text = '—';
        this._rows.uptime.value.text = '—';
        this._rows.temperature.value.text = '—';
    }

    _render(data) {
        if (this._destroyed || !data || !this._rows)
            return;
        const cpu = data.cpu?.percent;
        this._rows.cpu.value.text = Number.isFinite(cpu) ? cpu.toFixed(0) + '%' : '—';

        if (data.memory) {
            this._rows.memory.value.text =
                formatGiB(data.memory.usedBytes) + ' / ' + formatGiB(data.memory.totalBytes);
        } else {
            this._rows.memory.value.text = '—';
        }

        if (this._settings.showNetwork) {
            if (data.network) {
                const rx = data.network.rxPerSec;
                const tx = data.network.txPerSec;
                this._rows.network.value.text =
                    '↓ ' + formatRate(rx) + '  ↑ ' + formatRate(tx);
            } else {
                this._rows.network.value.text = '—';
            }
        }

        if (this._settings.showDisk) {
            if (data.disk) {
                this._rows.disk.value.text =
                    data.disk.usedPercent.toFixed(0) + '% · ' +
                    formatGiB(data.disk.freeBytes) + ' free';
            } else {
                this._rows.disk.value.text = '—';
            }
        }

        if (this._settings.showLoad) {
            const load = data.cpu?.loadAverage;
            this._rows.load.value.text = Number.isFinite(load) ? load.toFixed(2) : '—';
        }

        if (this._settings.showUptime)
            this._rows.uptime.value.text = formatUptime(data.uptimeSeconds);

        if (this._settings.showTemperature) {
            const celsius = data.temperature?.celsius;
            this._rows.temperature.value.text =
                Number.isFinite(celsius) ? celsius.toFixed(0) + ' °C' : '—';
        }
    }
}

export const systemMonitorWidgetDefinition = {
    id: 'system',
    name: 'System Monitor',
    version: 1,
    apiVersion: 1,
    category: 'system',
    description: 'Shared CPU, memory, network, disk, load, uptime, and temperature monitor.',
    defaultSize: { width: 280, height: 224 },
    minSize: { width: 230, height: 160 },
    maxSize: { width: 560, height: 360 },
    defaultSettings: DEFAULT_SETTINGS,
    validateSettings,
    create: ({ settings, diagnostics, scheduler }) =>
        new SystemMonitorView({ settings, diagnostics, scheduler }),
};
