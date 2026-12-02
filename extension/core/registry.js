export const WIDGET_API_VERSION = 1;

function validSize(size) {
    return size && Number.isFinite(size.width) && Number.isFinite(size.height) &&
        size.width > 0 && size.height > 0;
}

export class WidgetRegistry {
    constructor({ diagnostics }) {
        this._diagnostics = diagnostics;
        this._definitions = new Map();
    }

    register(definition) {
        if (!definition || typeof definition !== 'object')
            throw new Error('widget definition must be an object');
        if (typeof definition.id !== 'string' || definition.id.length === 0)
            throw new Error('widget definition is missing a stable id');
        if (typeof definition.name !== 'string' || definition.name.length === 0)
            throw new Error('widget definition ' + definition.id + ' is missing a name');
        if (definition.apiVersion !== WIDGET_API_VERSION)
            throw new Error('widget ' + definition.id + ' uses unsupported API version ' + definition.apiVersion);
        if (!Number.isInteger(definition.version) || definition.version < 1)
            throw new Error('widget ' + definition.id + ' needs a positive definition version');
        if (typeof definition.create !== 'function')
            throw new Error('widget ' + definition.id + ' is missing create()');
        if (!validSize(definition.defaultSize) || !validSize(definition.minSize) || !validSize(definition.maxSize))
            throw new Error('widget ' + definition.id + ' has invalid size constraints');
        if (definition.minSize.width > definition.maxSize.width ||
            definition.minSize.height > definition.maxSize.height)
            throw new Error('widget ' + definition.id + ' has minSize larger than maxSize');
        if (definition.defaultSize.width < definition.minSize.width ||
            definition.defaultSize.width > definition.maxSize.width ||
            definition.defaultSize.height < definition.minSize.height ||
            definition.defaultSize.height > definition.maxSize.height)
            throw new Error('widget ' + definition.id + ' has defaultSize outside its size constraints');
        if (this._definitions.has(definition.id))
            throw new Error('widget type ' + definition.id + ' is already registered');

        const normalized = Object.freeze({
            ...definition,
            defaultSettings: Object.freeze({
                ...(definition.defaultSettings && typeof definition.defaultSettings === 'object'
                    ? definition.defaultSettings : {}),
            }),
            defaultSize: Object.freeze({ ...definition.defaultSize }),
            minSize: Object.freeze({ ...definition.minSize }),
            maxSize: Object.freeze({ ...definition.maxSize }),
        });
        this._definitions.set(normalized.id, normalized);
        this._diagnostics.log('registry', 'registered ' + normalized.id + ' v' + normalized.version);
    }

    get(type) {
        return this._definitions.get(type) ?? null;
    }

    list() {
        return [...this._definitions.values()];
    }
}
