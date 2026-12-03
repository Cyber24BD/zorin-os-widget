import { isActive, normalizeFlags, shouldRefresh } from './lifecycle.js';
import { WidgetFrame } from '../ui/widgetFrame.js';

export class WidgetInstance {
    constructor({
        record, definition, geometry, host, diagnostics, onLayoutChanged,
        appearance = null, globalPreset = 'midnight', showResizeHandles = true,
        scheduler = null, onContextAction = null, services = null, onFirstLayout = null,
    }) {
        this._record = record;
        this._definition = definition;
        this._geometry = { ...geometry };
        this._appearance = appearance;
        this._globalPreset = globalPreset;
        this._showResizeHandles = Boolean(showResizeHandles);
        this._scheduler = scheduler;
        this._services = services ?? {};
        this._host = host;
        this._diagnostics = diagnostics;
        this._onLayoutChanged = onLayoutChanged;
        this._onFirstLayout = onFirstLayout;
        this._onContextAction = onContextAction;
        this._view = null;
        this._frame = null;
        this._chromeHidden = false;
        this._destroyed = false;
    }

    get id() {
        return this._record.id;
    }

    get type() {
        return this._record.type;
    }

    get record() {
        return this._record;
    }

    get geometry() {
        return { ...this._geometry };
    }

    get definition() {
        return this._definition;
    }

    get hasDefinition() {
        return Boolean(this._definition);
    }

    get hasActor() {
        return Boolean(this._frame);
    }

    get running() {
        return Boolean(this._view?.running);
    }

    activate() {
        if (this._destroyed || !this._definition)
            return;
        this._applyFlags();
    }

    setFlags(patch) {
        if (this._destroyed || !this._record)
            return null;
        this._record.flags = normalizeFlags(patch, this._record.flags);
        this._applyFlags();
        return { ...this._record.flags };
    }

    setSettings(rawSettings) {
        if (this._destroyed || !this._definition)
            return false;
        try {
            const settings = this._definition.validateSettings
                ? this._definition.validateSettings(rawSettings)
                : rawSettings;
            this._record.settings = { ...settings };
            if (this._view && typeof this._view.setSettings === 'function')
                this._view.setSettings(this._record.settings);
            return true;
        } catch (error) {
            this._diagnostics.error('widget', 'could not apply settings to ' + this.id, error);
            return false;
        }
    }

    setGeometry(geometry) {
        if (this._destroyed)
            return;
        this._geometry = { ...geometry };
        if (this._frame)
            this._frame.setGeometry(this._geometry);
    }

    setAppearance(appearance) {
        if (this._destroyed)
            return;
        this._appearance = appearance;
        if (this._frame)
            this._frame.setAppearance(this._appearance);
    }

    setGlobalPreset(preset) {
        if (this._destroyed)
            return;
        this._globalPreset = preset;
        if (this._frame)
            this._frame.setGlobalPreset(preset);
    }

    setShowResizeHandles(show) {
        if (this._destroyed)
            return;
        this._showResizeHandles = Boolean(show);
        if (this._frame)
            this._frame.setShowResizeHandle(this._showResizeHandles);
    }

    setChromeHidden(hidden) {
        this._chromeHidden = Boolean(hidden);
        if (this._frame)
            this._frame.setVisible(this._record.flags.visible && !this._chromeHidden);
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._destroyVisual();
        this._record = null;
        this._definition = null;
        this._host = null;
        this._scheduler = null;
        this._services = {};
        this._appearance = null;
        this._onLayoutChanged = null;
    }

    _applyFlags() {
        if (this._destroyed || !this._definition)
            return;
        if (!this._record.flags.enabled) {
            this._destroyVisual();
            return;
        }
        if (!this._frame)
            this._buildVisual();
        if (this._frame)
            this._syncRuntime();
    }

    _buildVisual() {
        let view = null;
        let frame = null;
        try {
            view = this._definition.create({
                ...this._services,
                settings: { ...this._record.settings },
                diagnostics: this._diagnostics,
                scheduler: this._scheduler,
            });
            if (!view || !view.actor)
                throw new Error('widget definition returned no actor');
            frame = new WidgetFrame({
                id: this.id,
                content: view.actor,
                geometry: this._geometry,
                minSize: this._definition.minSize,
                maxSize: this._definition.maxSize,
                host: this._host,
                locked: this._record.flags.locked,
                appearance: this._appearance,
                globalPreset: this._globalPreset,
                showResizeHandle: this._showResizeHandles,
                diagnostics: this._diagnostics,
                onCommit: geometry => {
                    this._geometry = { ...geometry };
                    this._diagnostics.log('widget', 'geometry committed for ' + this.id + ': ' + JSON.stringify(geometry));
                    if (this._onLayoutChanged)
                        this._onLayoutChanged(this.id, this._geometry);
                },
                onFirstLayout: geometry => {
                    this._geometry = { ...geometry };
                    if (this._onFirstLayout)
                        this._onFirstLayout(this.id, this._geometry);
                },
                onContextAction: this._onContextAction,
            });
            this._view = view;
            this._frame = frame;
            this._host.addActor(frame.actor, this.id);
            this._diagnostics.log('widget', 'created ' + this.id + ' (' + this.type + ')');
        } catch (error) {
            this._view = null;
            this._frame = null;
            if (frame) {
                try { this._host.removeActor(frame.actor); } catch (e) {}
            }
            if (view) {
                try { view.destroy(); } catch (e) {}
            }
            if (frame) {
                try { frame.destroy(); } catch (e) {}
            }
            this._diagnostics.error('widget', 'could not create ' + this.id + ' (' + this.type + ')', error);
        }
    }

    _syncRuntime() {
        if (!this._frame || !this._view)
            return;
        this._frame.setVisible(this._record.flags.visible && !this._chromeHidden);
        this._frame.setLocked(this._record.flags.locked);
        try {
            if (shouldRefresh(this._record.flags))
                this._view.start();
            else
                this._view.stop();
        } catch (error) {
            this._diagnostics.error('widget', 'runtime update failed for ' + this.id, error);
        }
    }

    _destroyVisual() {
        const hadVisual = Boolean(this._view || this._frame);
        if (this._view) {
            try {
                this._view.destroy();
            } catch (error) {
                this._diagnostics.warn('widget', 'view cleanup failed for ' + this.id + ': ' + error.message);
            }
            this._view = null;
        }
        if (this._frame) {
            try {
                this._host.removeActor(this._frame.actor);
            } catch (error) {
                this._diagnostics.warn('widget', 'host cleanup failed for ' + this.id + ': ' + error.message);
            }
            try {
                this._frame.destroy();
            } catch (error) {
                this._diagnostics.warn('widget', 'frame cleanup failed for ' + this.id + ': ' + error.message);
            }
            this._frame = null;
        }
        if (hadVisual)
            this._diagnostics.log('widget', 'destroyed actor for ' + this.id);
    }
}
