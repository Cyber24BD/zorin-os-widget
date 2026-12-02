import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {
    POWER_ACTIONS,
    POWER_ACTION_KEYS,
    invokePowerAction,
} from '../providers/powerActions.js';

const DEFAULT_SETTINGS = Object.freeze({
    showLock: true,
    showLogout: true,
    showSuspend: true,
    showRestart: true,
    showPowerOff: true,
    showTitle: true,
    compact: false,
});

const SETTING_BY_ACTION = Object.freeze({
    lock: 'showLock',
    logout: 'showLogout',
    suspend: 'showSuspend',
    restart: 'showRestart',
    powerOff: 'showPowerOff',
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

class PowerView {
    constructor({ settings, diagnostics }) {
        this._diagnostics = diagnostics;
        this._settings = validateSettings(settings);
        this._running = false;
        this._busy = false;
        this._destroyed = false;
        this._buttons = new Map();
        this._slots = new Map();

        this._title = new St.Label({
            text: 'POWER',
            style_class: 'zorin-widgets-power-title',
        });
        this._actions = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            y_expand: true,
            style_class: 'zorin-widgets-power-actions',
        });
        this._status = new St.Label({
            text: '',
            style_class: 'zorin-widgets-power-status',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            visible: false,
        });

        this.actor = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            y_expand: true,
            style_class: 'zorin-widgets-power-content',
        });
        this.actor.add_child(this._title);
        this.actor.add_child(this._actions);
        this.actor.add_child(this._status);

        for (const actionKey of POWER_ACTION_KEYS)
            this._actions.add_child(this._buildButton(actionKey));

        this._applySettings();
        this._syncEnabled();
    }

    get running() {
        return this._running;
    }

    start() {
        if (this._running || this._destroyed)
            return;
        this._running = true;
        this._syncEnabled();
    }

    stop() {
        this._running = false;
        this._syncEnabled();
    }

    setSettings(raw) {
        if (this._destroyed)
            return;
        this._settings = validateSettings(raw);
        this._applySettings();
        this._syncEnabled();
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._running = false;
        this._buttons.clear();
        this._slots.clear();
        if (this.actor) {
            this.actor.destroy();
            this.actor = null;
        }
        this._title = null;
        this._actions = null;
        this._slots = null;
        this._status = null;
    }

    _buildButton(actionKey) {
        const action = POWER_ACTIONS[actionKey];
        const classes = ['zorin-widgets-power-action'];
        if (actionKey === 'powerOff')
            classes.push('zorin-widgets-power-action-poweroff');
        else if (action.destructive)
            classes.push('zorin-widgets-power-action-destructive');

        const button = new St.Button({
            style_class: classes.join(' '),
            x_expand: true,
            y_expand: true,
            can_focus: true,
            reactive: false,
        });
        const row = new St.BoxLayout({
            x_expand: true,
        });
        const icon = new St.Icon({
            icon_name: action.icon,
            icon_size: 16,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'zorin-widgets-power-icon',
        });
        const label = new St.Label({
            text: action.label,
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'zorin-widgets-power-label',
        });
        const iconSlot = new St.Bin({
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'zorin-widgets-power-icon-slot',
        });
        iconSlot.set_child(icon);
        row.add_child(iconSlot);
        row.add_child(label);
        button.set_child(row);
        button.connect('clicked', () => this._invoke(actionKey));

        const slot = new St.Bin({
            x_expand: true,
            y_expand: true,
            style_class: 'zorin-widgets-power-slot',
        });
        slot.set_child(button);
        this._buttons.set(actionKey, button);
        this._slots.set(actionKey, slot);
        return slot;
    }

    _applySettings() {
        if (this._destroyed || !this.actor)
            return;
        this._title.visible = this._settings.showTitle;
        this.actor.style_class = this._settings.compact
            ? 'zorin-widgets-power-content zorin-widgets-compact'
            : 'zorin-widgets-power-content';
        let visibleCount = 0;
        for (const actionKey of this._buttons.keys()) {
            const settingKey = SETTING_BY_ACTION[actionKey];
            if (this._settings[settingKey] !== false)
                visibleCount += 1;
        }

        const expandRows = visibleCount >= 4;
        for (const [actionKey, button] of this._buttons) {
            const settingKey = SETTING_BY_ACTION[actionKey];
            const visible = this._settings[settingKey] !== false;
            const slot = this._slots.get(actionKey);
            button.visible = visible;
            button.y_expand = expandRows;
            slot.visible = visible;
            slot.y_expand = expandRows;
        }
    }

    _syncEnabled() {
        if (this._destroyed)
            return;
        const enabled = this._running && !this._busy;
        for (const button of this._buttons.values()) {
            button.reactive = enabled;
            button.can_focus = enabled;
            button.opacity = enabled ? 255 : 155;
        }
    }

    async _invoke(actionKey) {
        if (this._destroyed || !this._running || this._busy)
            return;
        const action = POWER_ACTIONS[actionKey];
        if (!action)
            return;

        this._busy = true;
        this._status.visible = false;
        this._syncEnabled();
        try {
            await invokePowerAction(actionKey);
        } catch (error) {
            if (!this._destroyed) {
                this._status.text = 'Could not ' + action.label.toLowerCase() + '.';
                this._status.visible = true;
                this._diagnostics.error('power', 'could not ' + action.label.toLowerCase(), error);
            }
        } finally {
            this._busy = false;
            this._syncEnabled();
        }
    }
}

export const powerWidgetDefinition = {
    id: 'power',
    name: 'Power',
    version: 1,
    apiVersion: 1,
    category: 'system',
    description: 'One-click lock, logout, suspend, restart, and power off.',
    defaultSize: { width: 280, height: 250 },
    minSize: { width: 240, height: 240 },
    maxSize: { width: 480, height: 420 },
    defaultSettings: DEFAULT_SETTINGS,
    validateSettings,
    create: ({ settings, diagnostics }) => new PowerView({ settings, diagnostics }),
};