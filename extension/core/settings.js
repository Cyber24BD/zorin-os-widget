import { APPEARANCE_PRESETS } from './appearance.js';

export { APPEARANCE_PRESETS };

const DEFAULT_VALUES = Object.freeze({
    appearancePreset: 'midnight',
    systemMonitorInterval: 5,
    systemMonitorShowNetwork: true,
    systemMonitorShowTemperature: true,
    showResizeHandles: true,
    pendingAction: '',
});

const SCHEMA_KEYS = Object.freeze({
    appearancePreset: 'appearance-preset',
    systemMonitorInterval: 'system-monitor-interval',
    systemMonitorShowNetwork: 'system-monitor-show-network',
    systemMonitorShowTemperature: 'system-monitor-show-temperature',
    showResizeHandles: 'show-resize-handles',
    pendingAction: 'pending-action',
});

function clampInterval(value) {
    if (!Number.isFinite(value))
        return DEFAULT_VALUES.systemMonitorInterval;
    return Math.max(2, Math.min(60, Math.round(value)));
}

export class ExtensionSettings {
    constructor({ extension = null, diagnostics = null }) {
        this._diagnostics = diagnostics;
        this._settings = null;
        this._handlers = new Set();
        this._changedId = 0;

        try {
            if (extension && typeof extension.getSettings === 'function')
                this._settings = extension.getSettings();
        } catch (error) {
            this._diagnostics?.warn('settings',
                'settings schema unavailable; using built-in defaults: ' + error.message);
        }

        if (this._settings) {
            this._changedId = this._settings.connect('changed', (settings, key) => {
                this._emit(key);
            });
        }
    }

    get available() {
        return Boolean(this._settings);
    }

    get appearancePreset() {
        const value = this._readString('appearancePreset');
        return APPEARANCE_PRESETS.includes(value) ? value : DEFAULT_VALUES.appearancePreset;
    }

    get systemMonitorInterval() {
        return clampInterval(this._readInt('systemMonitorInterval'));
    }

    get systemMonitorShowNetwork() {
        return this._readBoolean('systemMonitorShowNetwork');
    }

    get systemMonitorShowTemperature() {
        return this._readBoolean('systemMonitorShowTemperature');
    }

    get pendingAction() {
        return this._readString('pendingAction');
    }

 get showResizeHandles() {
        return this._readBoolean('showResizeHandles');
    }

    snapshot() {
        return {
            available: this.available,
            appearancePreset: this.appearancePreset,
            systemMonitorInterval: this.systemMonitorInterval,
            systemMonitorShowNetwork: this.systemMonitorShowNetwork,
            systemMonitorShowTemperature: this.systemMonitorShowTemperature,
            showResizeHandles: this.showResizeHandles,
        };
    }

    connect(callback) {
        if (typeof callback !== 'function')
            return () => {};
        this._handlers.add(callback);
        return () => this._handlers.delete(callback);
    }

    set(key, value) {
        if (!this._settings)
            return false;
        try {
            if (key === 'appearancePreset') {
                if (!APPEARANCE_PRESETS.includes(value))
                    return false;
                this._settings.set_string(SCHEMA_KEYS[key], value);
            } else if (key === 'systemMonitorInterval') {
                this._settings.set_int(SCHEMA_KEYS[key], clampInterval(value));
            } else if (key === 'systemMonitorShowNetwork' ||
                       key === 'systemMonitorShowTemperature' ||
                       key === 'showResizeHandles') {
                this._settings.set_boolean(SCHEMA_KEYS[key], Boolean(value));
            } else if (key === 'pendingAction') {
                if (typeof value !== 'string' || value.length > 2048)
                    return false;
                this._settings.set_string(SCHEMA_KEYS[key], value);
            } else {
                return false;
            }
            return true;
        } catch (error) {
            this._diagnostics?.warn('settings', 'could not update ' + key + ': ' + error.message);
            return false;
        }
    }

    destroy() {
        if (this._settings && this._changedId) {
            try {
                this._settings.disconnect(this._changedId);
            } catch (e) {
                // The settings object may already be gone during Shell shutdown.
            }
        }
        this._changedId = 0;
        this._handlers.clear();
        this._settings = null;
    }

    _readString(key) {
        if (!this._settings)
            return DEFAULT_VALUES[key];
        try {
            return this._settings.get_string(SCHEMA_KEYS[key]);
        } catch (e) {
            return DEFAULT_VALUES[key];
        }
    }

    _readInt(key) {
        if (!this._settings)
            return DEFAULT_VALUES[key];
        try {
            return this._settings.get_int(SCHEMA_KEYS[key]);
        } catch (e) {
            return DEFAULT_VALUES[key];
        }
    }

    _readBoolean(key) {
        if (!this._settings)
            return DEFAULT_VALUES[key];
        try {
            return this._settings.get_boolean(SCHEMA_KEYS[key]);
        } catch (e) {
            return DEFAULT_VALUES[key];
        }
    }

    _emit(key) {
        for (const callback of [...this._handlers]) {
            try {
                callback(key, this.snapshot());
            } catch (error) {
                this._diagnostics?.error('settings', 'settings listener failed', error);
            }
        }
    }
}
