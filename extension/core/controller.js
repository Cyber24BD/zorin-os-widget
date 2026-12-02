import GLib from 'gi://GLib';
import { Diagnostics } from './diagnostics.js';
import { StateStore } from './storage.js';
import { defaultAppearance, defaultInstances, defaultLayout,
    validateAppearance, validateInstances, validateLayout } from './documents.js';
import { WidgetRegistry } from './registry.js';
import { DesktopHost } from '../host/desktopHost.js';
import { InstanceManager } from './instanceManager.js';
import { ExtensionSettings } from './settings.js';
import { Scheduler } from './scheduler.js';
import { SystemProvider } from '../providers/system.js';
import { NetworkUsageProvider } from '../providers/networkUsage.js';
import { clockWidgetDefinition } from '../widgets/clockWidget.js';
import { systemMonitorWidgetDefinition } from '../widgets/systemMonitorWidget.js';
import { networkWidgetDefinition } from '../widgets/networkWidget.js';
import { powerWidgetDefinition } from '../widgets/powerWidget.js';
import { captureWidgetDefinition } from '../widgets/captureWidget.js';
import { CaptureService } from '../providers/capture.js';
import { AreaSelector } from '../ui/areaSelector.js';
import { CaptureOverlay } from '../ui/captureOverlay.js';
import { FloatingCaptureButton } from '../ui/floatingCaptureButton.js';
import { CaptureIndicator } from '../ui/quickSettingsCapture.js';
import { CaptureShortcuts } from './captureShortcuts.js';
import { defaultFlags } from './lifecycle.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const DOCUMENTS = Object.freeze({
    instances: 'instances.json',
    layout: 'layout.json',
    appearance: 'appearance.json',
});

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class DesktopWidgetsController {
    constructor({ extension }) {
        this._extension = extension;
        this._diagnostics = new Diagnostics();
        this._registry = null;
        this._store = null;
        this._host = null;
        this._manager = null;
        this._settings = null;
        this._scheduler = null;
        this._systemProvider = null;
        this._networkProvider = null;
        this._networkKeepAlive = null;
        this._captureService = null;
        this._captureOverlay = null;
        this._floatingCapture = null;
        this._captureIndicator = null;
        this._areaSelector = null;
        this._captureShortcuts = null;
        this._settingsUnsubscribe = null;
        this._saveTimer = 0;
        this._snapshotTimer = 0;
        this._dirty = new Set();
        this._destroyed = false;
    }

    enable() {
        try {
            this._host = new DesktopHost({ diagnostics: this._diagnostics });
            this._registry = new WidgetRegistry({ diagnostics: this._diagnostics });
            this._registry.register(clockWidgetDefinition);
            this._registry.register(systemMonitorWidgetDefinition);
            this._registry.register(networkWidgetDefinition);
            this._registry.register(powerWidgetDefinition);
            this._registry.register(captureWidgetDefinition);
            this._settings = new ExtensionSettings({
                extension: this._extension,
                diagnostics: this._diagnostics,
            });
            this._scheduler = new Scheduler({ diagnostics: this._diagnostics });
            this._systemProvider = new SystemProvider({ diagnostics: this._diagnostics });
            this._scheduler.registerProvider('system', {
                intervalMs: this._settings.systemMonitorInterval * 1000,
                collect: () => this._systemProvider.collect(),
            });
            this._store = new StateStore({ diagnostics: this._diagnostics });
            this._networkProvider = new NetworkUsageProvider({
                store: this._store,
                diagnostics: this._diagnostics,
            });
            this._scheduler.registerProvider('network-usage', {
                intervalMs: 5000,
                collect: () => this._networkProvider.collect(),
            });

            this._areaSelector = new AreaSelector();
            this._captureService = new CaptureService({
                settings: this._settings,
                diagnostics: this._diagnostics,
                areaSelector: this._areaSelector,
                notify: (title, body) => Main.notify(title, body),
                onOpenPreferences: () => this.openPreferences(),
            });
            this._captureService.registerChromeHider(hidden => this._manager?.setChromeHidden(hidden));
            this._captureOverlay = new CaptureOverlay(this._captureService);
            this._floatingCapture = new FloatingCaptureButton({
                service: this._captureService,
                settings: this._settings,
                onActivate: () => this._captureOverlay.open(),
            });
            this._captureIndicator = new CaptureIndicator(this._captureService);
            this._addCaptureIndicator();
            this._captureShortcuts = new CaptureShortcuts({
                settings: this._settings,
                service: this._captureService,
                overlay: this._captureOverlay,
                diagnostics: this._diagnostics,
            });
            this._captureShortcuts.enable();
        } catch (error) {
            this._diagnostics.error('controller', 'could not initialize extension', error);
            this._settings?.destroy();
            this._settings = null;
            this._scheduler?.destroy();
            this._scheduler = null;
            this._systemProvider?.destroy();
            this._systemProvider = null;
            this._networkProvider?.destroy();
            this._networkProvider = null;
            this._destroyCaptureUi();
            this._host?.destroy();
            this._host = null;
            return;
        }
        this._diagnostics.log('controller', 'enabling desktop widgets');
        this._load().catch(error => {
            if (!this._destroyed)
                this._diagnostics.error('controller', 'initialization failed', error);
        });
    }

    async _load() {
        const [instancesDoc, layoutDoc, appearanceDoc] = await Promise.all([
            this._store.load('instances.json', {
                defaults: defaultInstances,
                version: 1,
                validate: data => validateInstances(data, this._diagnostics),
            }),
            this._store.load('layout.json', {
                defaults: defaultLayout,
                version: 1,
                validate: data => validateLayout(data, this._diagnostics),
            }),
            this._store.load('appearance.json', {
                defaults: defaultAppearance,
                version: 1,
                validate: data => validateAppearance(data, this._diagnostics),
            }),
            this._networkProvider.load(),
        ]);
        if (this._destroyed)
            return;

        const seedDefaults = instancesDoc.status === 'missing' ||
            (instancesDoc.status === 'recovered' && instancesDoc.data.instances.length === 0);
        let instancesData = instancesDoc.data;
        if (seedDefaults) {
            instancesData = {
                version: 1,
                instances: [this._makeSeedRecord()],
            };
        }

        this._manager = new InstanceManager({
            registry: this._registry,
            host: this._host,
            diagnostics: this._diagnostics,
            onDirty: kind => this._scheduleSave(kind),
            scheduler: this._scheduler,
            globalPreset: this._settings.appearancePreset,
            showResizeHandles: this._settings.showResizeHandles,
            globalDefaults: this._currentGlobalDefaults(),
            onOpenPreferences: () => this.openPreferences(),
            services: {capture: this._captureService},
        });
        this._manager.restore({
            instances: instancesData,
            layout: layoutDoc.data,
            appearance: appearanceDoc.data,
        });
        this._host.connectMonitorsChanged(() => this._manager?.reflow());
        this._networkKeepAlive = this._scheduler.subscribe('network-usage', () => {});
        this._settingsUnsubscribe = this._settings.connect(key => this._onSettingChanged(key));
        this._consumePendingAction();

        if (seedDefaults) {
            this._diagnostics.log('controller', 'created a default clock instance');
            this._scheduleSave('instances', 'layout', 'appearance');
        } else {
            const repairKinds = [];
            if (instancesDoc.status !== 'ok')
                repairKinds.push('instances');
            if (layoutDoc.status !== 'ok')
                repairKinds.push('layout');
            if (appearanceDoc.status !== 'ok')
                repairKinds.push('appearance');
            if (repairKinds.length > 0) {
                this._diagnostics.log('controller', 'repairing documents: ' + repairKinds.join(', '));
                this._scheduleSave(...repairKinds);
            }
        }
        this._diagnostics.log('controller', 'ready with ' + this._manager.count +
            ' instance(s), ' + this._manager.actorCount + ' actor(s); settings=' +
            (this._settings.available ? 'available' : 'fallback') +
            '; preset=' + this._settings.appearancePreset);
        this._snapshotTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
            this._snapshotTimer = 0;
            if (!this._destroyed && this._manager)
                this._diagnostics.log('controller', 'snapshot ' + JSON.stringify(this._manager.snapshot()));
            return GLib.SOURCE_REMOVE;
        });
    }

    _currentGlobalDefaults() {
        return {
            system: {
                showDisk: true,
                showLoad: true,
                showUptime: true,
                showTemperature: this._settings.systemMonitorShowTemperature,
            },
            capture: {
                showTitle: true,
                showFolders: true,
                showLastCapture: true,
                compact: false,
            },
        };
    }

    _addCaptureIndicator() {
        const quickSettings = Main.panel.statusArea?.quickSettings;
        if (!quickSettings || !this._captureIndicator) {
            this._diagnostics?.warn('capture', 'Quick Settings are unavailable');
            return;
        }
        quickSettings.addExternalIndicator(this._captureIndicator, 1);
        this._captureIndicator.setShown(this._settings.captureQuickSettings);
    }

    _destroyCaptureUi() {
        this._captureShortcuts?.destroy();
        this._captureShortcuts = null;
        this._captureOverlay?.destroy();
        this._captureOverlay = null;
        this._floatingCapture?.destroy();
        this._floatingCapture = null;
        this._captureIndicator?.destroy();
        this._captureIndicator = null;
        this._areaSelector?.destroy();
        this._areaSelector = null;
        this._captureService?.destroy();
        this._captureService = null;
    }

    _onSettingChanged(key) {
        if (this._destroyed || !this._manager)
            return;
        if (key === 'appearance-preset') {
            this._manager.setGlobalPreset(this._settings.appearancePreset);
        } else if (key === 'show-resize-handles') {
            this._manager.setShowResizeHandles(this._settings.showResizeHandles);
        } else if (key === 'system-monitor-interval') {
            this._scheduler?.setInterval('system', this._settings.systemMonitorInterval * 1000);
        } else if (key === 'system-monitor-show-temperature') {
            this._manager.setGlobalDefaults(this._currentGlobalDefaults());
        } else if (key === 'pending-action') {
            this._consumePendingAction();
        } else if (key === 'capture-quick-settings') {
            this._captureIndicator?.setShown(this._settings.captureQuickSettings);
        }
    }

    _consumePendingAction() {
        const raw = this._settings?.pendingAction ?? '';
        if (!raw)
            return;
        this._settings.set('pendingAction', '');

        let action = null;
        try {
            action = JSON.parse(raw);
        } catch (error) {
            this._diagnostics.warn('controller', 'ignored malformed settings action');
            return;
        }
        if (!action || typeof action !== 'object' ||
            typeof action.id !== 'string' || action.id.length === 0) {
            this._diagnostics.warn('controller', 'ignored invalid settings action');
            return;
        }

        if (action.action === 'create' && typeof action.type === 'string') {
            const record = this.createInstance(action.type);
            if (record) {
                this._diagnostics.log('controller',
                    'created ' + action.type + ' from preferences');
            }
            return;
        }

        if (typeof action.target !== 'string' || action.target.length === 0) {
            this._diagnostics.warn('controller', 'ignored settings action without a target');
            return;
        }

        if (action.action === 'remove') {
            if (this.removeInstance(action.target))
                this._diagnostics.log('controller', 'removed widget from preferences');
        } else if (action.action === 'duplicate') {
            const duplicateId = this.duplicateInstance(action.target);
            if (duplicateId)
                this._diagnostics.log('controller', 'duplicated widget from preferences');
        } else if (action.action === 'update') {
            let applied = false;
            if (isRecord(action.settings))
                applied = this.setSettings(action.target, action.settings) || applied;
            if (isRecord(action.appearance))
                applied = this.setAppearance(action.target, action.appearance) || applied;
            if (isRecord(action.flags))
                applied = Boolean(this.setFlags(action.target, action.flags)) || applied;
            if (applied)
                this._diagnostics.log('controller', 'updated widget from preferences');
            else
                this._diagnostics.warn('controller', 'could not update widget from preferences');
        } else {
            this._diagnostics.warn('controller', 'ignored unknown settings action: ' + action.action);
        }
    }

    _makeSeedRecord() {
        const definition = this._registry.get('clock');
        const settings = definition.validateSettings
            ? definition.validateSettings(definition.defaultSettings)
            : definition.defaultSettings;
        return {
            id: GLib.uuid_string_random(),
            type: definition.id,
            definitionVersion: definition.version,
            flags: defaultFlags(),
            settings: { ...settings },
            refresh: {},
        };
    }

    createInstance(typeId, options) {
        if (!this._ensureReady())
            return null;
        try {
            return this._manager.createInstance(typeId, options);
        } catch (error) {
            this._diagnostics.error('controller', 'could not create ' + typeId, error);
            return null;
        }
    }

    duplicateInstance(id) {
        if (!this._ensureReady())
            return null;
        try {
            return this._manager.duplicateInstance(id);
        } catch (error) {
            this._diagnostics.error('controller', 'could not duplicate ' + id, error);
            return null;
        }
    }

    removeInstance(id) {
        if (!this._ensureReady())
            return false;
        return this._manager.removeInstance(id);
    }

    setFlags(id, patch) {
        if (!this._ensureReady())
            return null;
        return this._manager.setFlags(id, patch);
    }

    setSettings(id, settings) {
        if (!this._ensureReady())
            return false;
        return this._manager.setSettings(id, settings);
    }

    setGeometry(id, geometry) {
        if (!this._ensureReady())
            return false;
        try {
            return this._manager.setGeometry(id, geometry);
        } catch (error) {
            this._diagnostics.error('controller', 'could not set geometry for ' + id, error);
            return false;
        }
    }

    setAppearance(id, appearance) {
        if (!this._ensureReady())
            return false;
        return this._manager.setAppearance(id, appearance);
    }

    openPreferences() {
        const uuid = this._extension?.uuid;
        if (typeof uuid !== 'string' || uuid.length === 0)
            return false;
        try {
            const launched = GLib.spawn_command_line_async(
                'gnome-extensions prefs ' + GLib.shell_quote(uuid));
            if (!launched)
                this._diagnostics.warn('controller', 'could not launch preferences');
            return launched;
        } catch (error) {
            this._diagnostics.warn('controller', 'could not launch preferences: ' + error.message);
            return false;
        }
    }

    snapshot() {
        return this._manager ? this._manager.snapshot() : [];
    }

    get settings() {
        return this._settings;
    }

    get diagnostics() {
        return this._diagnostics;
    }

    _ensureReady() {
        if (this._manager && !this._destroyed)
            return true;
        this._diagnostics.warn('controller', 'operation ignored until initialization completes');
        return false;
    }

    _scheduleSave(...kinds) {
        if (this._destroyed)
            return;
        for (const kind of kinds)
            this._dirty.add(kind);
        if (this._saveTimer)
            return;
        this._saveTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._saveTimer = 0;
            this._flushDirty();
            return GLib.SOURCE_REMOVE;
        });
    }

    _flushDirty() {
        if (this._destroyed || !this._manager || !this._store || this._dirty.size === 0)
            return;
        const documents = this._manager.exportDocuments();
        const dirty = [...this._dirty];
        this._dirty.clear();
        this._diagnostics.log('controller', 'persisting ' + dirty.join(', '));
        for (const kind of dirty) {
            const name = DOCUMENTS[kind];
            if (!name)
                continue;
            this._store.save(name, documents[kind]).catch(error => {
                this._diagnostics.error('storage', 'could not save ' + name, error);
            });
        }
    }

    destroy() {
        if (this._destroyed)
            return;
        if (this._saveTimer) {
            GLib.source_remove(this._saveTimer);
            this._saveTimer = 0;
        }
        if (this._snapshotTimer) {
            GLib.source_remove(this._snapshotTimer);
            this._snapshotTimer = 0;
        }
        this._flushDirty();
        this._destroyed = true;
        this._settingsUnsubscribe?.();
        this._settingsUnsubscribe = null;
        if (this._manager) {
            this._manager.destroy();
            this._manager = null;
        }
        this._networkKeepAlive?.();
        this._networkKeepAlive = null;
        this._scheduler?.destroy();
        this._scheduler = null;
        this._systemProvider?.destroy();
        this._systemProvider = null;
        this._networkProvider?.destroy();
        this._networkProvider = null;
        this._destroyCaptureUi();
        this._settings?.destroy();
        this._settings = null;
        this._store?.destroy();
        this._host?.destroy();
        this._host = null;
        this._diagnostics.log('controller', 'disabled desktop widgets');
    }
}
