import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {
    formatNetworkBytes,
    formatNetworkRate,
    formatTrackingSince,
} from '../providers/networkUsage.js';

const DEFAULT_SETTINGS = Object.freeze({
    showCurrent: true,
    showToday: true,
    showMonth: true,
    showInterface: true,
    showTrackingSince: true,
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

function usageText(counter) {
    if (!counter)
        return '—';
    return '↓ ' + formatNetworkBytes(counter.rx) +
        '   ↑ ' + formatNetworkBytes(counter.tx);
}

function rateText(rx, tx) {
    if (!Number.isFinite(rx) && !Number.isFinite(tx))
        return '—';
    return '↓ ' + formatNetworkRate(rx) +
        '   ↑ ' + formatNetworkRate(tx);
}

function interfaceText(iface, link) {
    if (!iface)
        return 'No default route';
    return link ? iface + ' · ' + link : iface;
}

class NetworkView {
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
            style_class: 'zorin-widgets-network-content',
        });
        this._title = new St.Label({
            text: 'NETWORK',
            style_class: 'zorin-widgets-system-title',
            x_align: Clutter.ActorAlign.START,
        });
        this.actor.add_child(this._title);

        this._rows = {
            today: this._addRow('Today'),
            month: this._addRow('This month'),
            current: this._addRow('Now'),
            iface: this._addRow('Interface'),
            tracking: this._addRow('Tracking since'),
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
            this._diagnostics?.warn('network', 'shared scheduler is unavailable');
            this._showEmpty();
            return;
        }
        try {
            this._running = true;
            this._unsubscribe = this._scheduler.subscribe('network-usage',
                data => this._render(data));
        } catch (error) {
            this._running = false;
            this._unsubscribe = null;
            this._diagnostics?.error('network', 'could not subscribe to network data', error);
            this._showEmpty();
        }
    }

    stop() {
        this._running = false;
        if (this._unsubscribe) {
            try {
                this._unsubscribe();
            } catch (error) {
                this._diagnostics?.warn('network',
                    'could not stop network subscription: ' + error.message);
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
        this._rows.today.row.visible = this._settings.showToday;
        this._rows.month.row.visible = this._settings.showMonth;
        this._rows.current.row.visible = this._settings.showCurrent;
        this._rows.iface.row.visible = this._settings.showInterface;
        this._rows.tracking.row.visible = this._settings.showTrackingSince;
        if (this._settings.compact)
            this.actor.add_style_class_name('zorin-widgets-compact');
        else
            this.actor.remove_style_class_name('zorin-widgets-compact');
    }

    _showEmpty() {
        if (!this._rows)
            return;
        for (const row of Object.values(this._rows))
            row.value.text = '—';
    }

    _render(data) {
        if (this._destroyed || !data || !this._rows)
            return;
        this._rows.today.value.text = usageText(data.today);
        this._rows.month.value.text = usageText(data.month);
        this._rows.current.value.text = rateText(data.rxPerSec, data.txPerSec);
        this._rows.iface.value.text = interfaceText(data.iface, data.link);
        this._rows.tracking.value.text = formatTrackingSince(data.trackingSince);
    }
}

export const networkWidgetDefinition = {
    id: 'network',
    name: 'Network',
    version: 1,
    apiVersion: 1,
    category: 'system',
    description: 'Live network speed with today and monthly data usage.',
    defaultSize: { width: 300, height: 200 },
    minSize: { width: 260, height: 160 },
    maxSize: { width: 560, height: 360 },
    defaultSettings: DEFAULT_SETTINGS,
    validateSettings,
    create: ({ settings, diagnostics, scheduler }) =>
        new NetworkView({ settings, diagnostics, scheduler }),
};
