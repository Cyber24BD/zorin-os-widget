import GLib from 'gi://GLib';
import { defaultFlags, normalizeFlags } from './lifecycle.js';
import { WidgetInstance } from './widgetInstance.js';
import { APPEARANCE_PRESETS, normalizeAppearanceRecord } from './appearance.js';

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

export class InstanceManager {
    constructor({
        registry, host, diagnostics, onDirty, scheduler = null,
        globalPreset = 'midnight', showResizeHandles = true,
        globalDefaults = {}, onOpenPreferences = null, services = null,
    }) {
        this._registry = registry;
        this._host = host;
        this._diagnostics = diagnostics;
        this._onDirty = onDirty;
        this._scheduler = scheduler;
        this._globalPreset = globalPreset;
        this._showResizeHandles = Boolean(showResizeHandles);
        this._globalDefaults = globalDefaults;
        this._onOpenPreferences = onOpenPreferences;
        this._services = services ?? {};
        this._instances = new Map();
        this._layout = {};
        this._appearance = {};
        this._destroyed = false;
    }

    restore({ instances, layout, appearance }) {
        this._layout = { ...(layout.layout ?? {}) };
        this._appearance = { ...(appearance.appearance ?? {}) };
        let index = 0;
        for (const record of instances.instances ?? []) {
            if (this._instances.has(record.id)) {
                this._diagnostics.warn('manager', 'duplicate instance id ' + record.id + ' was ignored');
                continue;
            }
            const definition = this._registry.get(record.type);
            if (!definition) {
                this._diagnostics.once('unknown-type-' + record.type, 'warn', 'manager',
                    'widget type ' + record.type + ' is unavailable; retaining instance ' + record.id);
            }
            const geometry = this._normalizeGeometry(definition, this._layout[record.id], index);
            const appearanceRecord = normalizeAppearanceRecord(this._appearance[record.id]);
            const instance = new WidgetInstance({
                record,
                definition,
                geometry,
                appearance: appearanceRecord,
                globalPreset: this._globalPreset,
                showResizeHandles: this._showResizeHandles,
                scheduler: this._scheduler,
                services: this._services,
                host: this._host,
                diagnostics: this._diagnostics,
                onLayoutChanged: (id, nextGeometry) => {
                    this._layout[id] = { ...nextGeometry };
                    this._markDirty('layout');
                },
                onFirstLayout: (id, nextGeometry) => {
                    this._layout[id] = { ...nextGeometry };
                },
                onContextAction: action => this._handleContextAction(record.id, action),
            });
            this._instances.set(record.id, instance);
            this._layout[record.id] = geometry;
            this._appearance[record.id] = appearanceRecord;
            instance.activate();
            index++;
        }
        this._diagnostics.log('manager', 'restored ' + this._instances.size + ' widget instance(s)');
    }

    createInstance(typeId, options = {}) {
        const definition = this._registry.get(typeId);
        if (!definition)
            throw new Error('unknown widget type ' + typeId);
        const id = GLib.uuid_string_random();
        const index = this._instances.size;
        const defaultSettings = this._globalDefaults[typeId] ?? definition.defaultSettings;
        const settings = definition.validateSettings
            ? definition.validateSettings(options.settings ?? defaultSettings)
            : (options.settings ?? defaultSettings);
        const record = {
            id,
            type: typeId,
            definitionVersion: definition.version,
            flags: normalizeFlags(options.flags, defaultFlags()),
            settings: clone(settings),
            refresh: {},
        };
        const geometry = this._normalizeGeometry(definition, options.geometry, index);
        const appearanceRecord = normalizeAppearanceRecord(options.appearance);
        const instance = new WidgetInstance({
            record,
            definition,
            geometry,
            appearance: appearanceRecord,
            globalPreset: this._globalPreset,
            showResizeHandles: this._showResizeHandles,
            scheduler: this._scheduler,
            services: this._services,
            host: this._host,
            diagnostics: this._diagnostics,
            onLayoutChanged: (changedId, nextGeometry) => {
                this._layout[changedId] = { ...nextGeometry };
                this._markDirty('layout');
            },
            onFirstLayout: (changedId, nextGeometry) => {
                this._layout[changedId] = { ...nextGeometry };
            },
            onContextAction: action => this._handleContextAction(id, action),
        });
        this._instances.set(id, instance);
        this._layout[id] = geometry;
        this._appearance[id] = appearanceRecord;
        instance.activate();
        this._markDirty('instances', 'layout', 'appearance');
        return id;
    }

    duplicateInstance(id) {
        const source = this._instances.get(id);
        if (!source || !source.hasDefinition)
            throw new Error('cannot duplicate unavailable instance ' + id);
        const record = clone(source.record);
        const geometry = source.geometry;
        return this.createInstance(record.type, {
            settings: record.settings,
            appearance: this._appearance[id],
            flags: { ...record.flags, locked: false },
            geometry: {
                ...geometry,
                x: geometry.x + 24,
                y: geometry.y + 24,
            },
        });
    }

    setFlags(id, patch) {
        const instance = this._instances.get(id);
        if (!instance)
            return null;
        const flags = instance.setFlags(patch);
        this._markDirty('instances');
        return flags;
    }

    setSettings(id, settings) {
        const instance = this._instances.get(id);
        if (!instance)
            return false;
        const applied = instance.setSettings(settings);
        if (applied)
            this._markDirty('instances');
        return applied;
    }

    setGeometry(id, geometry) {
        const instance = this._instances.get(id);
        if (!instance)
            return false;
        const next = this._normalizeGeometry(instance.definition, geometry, 0);
        instance.setGeometry(next);
        this._layout[id] = { ...next };
        this._markDirty('layout');
        return true;
    }

    setAppearance(id, appearance) {
        const instance = this._instances.get(id);
        if (!instance || !instance.hasDefinition)
            return false;
        const normalized = normalizeAppearanceRecord(appearance);
        instance.setAppearance(normalized);
        this._appearance[id] = normalized;
        this._markDirty('appearance');
        return true;
    }

    setGlobalDefaults(globalDefaults) {
        this._globalDefaults = globalDefaults ?? {};
    }

    setGlobalPreset(preset) {
        if (!APPEARANCE_PRESETS.includes(preset) || preset === this._globalPreset)
            return;
        this._globalPreset = preset;
        for (const instance of this._instances.values())
            instance.setGlobalPreset(preset);
    }

    setShowResizeHandles(show) {
        const visible = Boolean(show);
        if (visible === this._showResizeHandles)
            return;
        this._showResizeHandles = visible;
        for (const instance of this._instances.values())
            instance.setShowResizeHandles(visible);
    }

    setChromeHidden(hidden) {
        for (const instance of this._instances.values())
            instance.setChromeHidden(hidden);
    }

    reflow() {
        let changed = false;
        let index = 0;
        for (const [id, instance] of this._instances) {
            if (instance.hasDefinition) {
                const current = instance.geometry;
                const next = this._normalizeGeometry(instance.definition, current, index);
                if (next.x !== current.x || next.y !== current.y ||
                    next.width !== current.width || next.height !== current.height ||
                    next.monitor !== current.monitor) {
                    instance.setGeometry(next);
                    this._layout[id] = next;
                    changed = true;
                }
            }
            index++;
        }
        if (changed)
            this._markDirty('layout');
    }

    _handleContextAction(id, action) {
        if (this._destroyed)
            return;
        const instance = this._instances.get(id);
        if (!instance)
            return;
        try {
            if (action === 'preferences') {
                if (this._onOpenPreferences)
                    this._onOpenPreferences();
                else
                    this._diagnostics.warn('manager', 'preferences opener is unavailable');
            } else if (action === 'toggle-lock') {
                this.setFlags(id, { locked: !instance.record.flags.locked });
            } else if (action === 'hide') {
                this.setFlags(id, { visible: false });
            } else if (action === 'duplicate') {
                this.duplicateInstance(id);
            } else if (action === 'remove') {
                this.removeInstance(id);
            } else {
                this._diagnostics.warn('manager', 'ignored unknown context action: ' + action);
            }
        } catch (error) {
            this._diagnostics.error('manager',
                'context action ' + action + ' failed for ' + id, error);
        }
    }

    removeInstance(id) {
        const instance = this._instances.get(id);
        if (!instance)
            return false;
        instance.destroy();
        this._instances.delete(id);
        delete this._layout[id];
        delete this._appearance[id];
        this._markDirty('instances', 'layout', 'appearance');
        return true;
    }

    getInstance(id) {
        return this._instances.get(id) ?? null;
    }

    get count() {
        return this._instances.size;
    }

    get actorCount() {
        let count = 0;
        for (const instance of this._instances.values()) {
            if (instance.hasActor)
                count++;
        }
        return count;
    }

    snapshot() {
        return [...this._instances.values()].map(instance => ({
            id: instance.id,
            type: instance.type,
            flags: { ...instance.record.flags },
            settings: { ...instance.record.settings },
            appearance: normalizeAppearanceRecord(this._appearance[instance.id]),
            geometry: instance.geometry,
            hasActor: instance.hasActor,
            running: instance.running,
            known: instance.hasDefinition,
        }));
    }

    exportDocuments() {
        const ids = new Set(this._instances.keys());
        const instances = [...this._instances.values()].map(instance => clone(instance.record));
        const layout = {};
        const appearance = {};
        for (const id of ids) {
            if (this._layout[id])
                layout[id] = { ...this._layout[id] };
            if (this._appearance[id])
                appearance[id] = clone(this._appearance[id]);
        }
        return {
            instances: { version: 1, instances },
            layout: { version: 1, layout },
            appearance: { version: 1, appearance },
        };
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        for (const instance of this._instances.values())
            instance.destroy();
        this._instances.clear();
        this._layout = {};
        this._appearance = {};
        this._onDirty = null;
        this._onOpenPreferences = null;
        this._services = {};
    }

    _normalizeGeometry(definition, raw, index) {
        const fallback = this._defaultGeometry(definition, index);
        const requested = raw ?? fallback;
        let monitor = Number.isInteger(requested.monitor) ? requested.monitor : fallback.monitor;
        let area = this._host.getWorkArea(monitor);
        if (monitor < 0) {
            monitor = fallback.monitor;
            area = this._host.getWorkArea(monitor);
        }
        monitor = this._host.getMonitorAt(
            area.x + Math.floor(area.width / 2), area.y + Math.floor(area.height / 2));
        area = this._host.getWorkArea(monitor);
        const minSize = definition?.minSize ?? { width: 180, height: 84 };
        const maxSize = definition?.maxSize ?? { width: 2000, height: 2000 };
        const width = clamp(Math.round(requested.width || fallback.width),
            minSize.width, Math.min(maxSize.width, area.width));
        const height = clamp(Math.round(requested.height || fallback.height),
            minSize.height, Math.min(maxSize.height, area.height));
        return {
            x: clamp(Math.round(requested.x ?? fallback.x), area.x, area.x + area.width - width),
            y: clamp(Math.round(requested.y ?? fallback.y), area.y, area.y + area.height - height),
            width,
            height,
            monitor,
        };
    }

    _defaultGeometry(definition, index) {
        const size = definition?.defaultSize ?? { width: 232, height: 96 };
        const monitor = this._host.getPrimaryIndex();
        const area = this._host.getWorkArea(monitor);
        const offset = (index % 6) * 16;
        return {
            x: area.x + area.width - size.width - 32 - offset,
            y: area.y + 32 + offset,
            width: size.width,
            height: size.height,
            monitor: monitor >= 0 ? monitor : 0,
        };
    }

    _markDirty(...kinds) {
        if (this._onDirty) {
            for (const kind of kinds)
                this._onDirty(kind);
        }
    }
}
