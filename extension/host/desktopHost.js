import GLib from 'gi://GLib';
import * as compat from '../compat/shell.js';

export class DesktopHost {
    constructor({ diagnostics }) {
        this._diagnostics = diagnostics;
        this._destroyed = false;
        this._actors = new Map();
        this._signals = [];
        this._restackId = 0;
        this._monitorsChangedId = 0;
        this._monitorsChangedCallback = null;
        this._restacking = false;
        this._lastStackSignature = null;

        const windowGroup = compat.getWindowGroup();
        const backgroundGroup = compat.getBackgroundGroup();
        this._host = windowGroup ?? backgroundGroup;
        this._usingWindowGroup = Boolean(windowGroup);
        if (!this._host)
            throw new Error('no desktop host actor is available');

        const primaryArea = compat.getWorkArea(compat.getPrimaryIndex());
        this._diagnostics.log('host',
            'using ' + (this._usingWindowGroup ? 'window group' : 'background group') +
            '; shell=' + compat.getShellVersion() +
            '; work-area=' + [primaryArea.x, primaryArea.y, primaryArea.width, primaryArea.height].join('x'));

        const display = compat.getDisplay();
        this._signals.push([display, display.connect('restacked', () => this._scheduleRestack())]);
        this._signals.push([display, display.connect('window-created', () => this._scheduleRestack())]);
        try {
            const layoutManager = compat.getLayoutManager();
            this._signals.push([layoutManager, layoutManager.connect('monitors-changed', () => this._scheduleMonitorsChanged())]);
        } catch (e) {
            this._diagnostics.warn('host', 'could not watch monitor changes: ' + e.message);
        }
    }

    get hostKind() {
        return this._usingWindowGroup ? 'window_group' : 'background_group';
    }

    get actorCount() {
        return this._actors.size;
    }

    addActor(actor, id) {
        if (this._destroyed)
            throw new Error('desktop host is destroyed');
        if (this._actors.has(id))
            throw new Error('actor id already registered: ' + id);
        if (actor.get_parent())
            actor.get_parent().remove_child(actor);
        this._host.add_child(actor);
        this._actors.set(id, actor);
        this._scheduleRestack();
    }

    removeActor(actor) {
        for (const [id, registered] of this._actors) {
            if (registered !== actor)
                continue;
            const parent = actor.get_parent();
            if (parent)
                parent.remove_child(actor);
            this._actors.delete(id);
            this._scheduleRestack();
            return;
        }
    }

    restackNow() {
        this._restack();
    }

    connectMonitorsChanged(callback) {
        this._monitorsChangedCallback = typeof callback === 'function' ? callback : null;
    }

    getWorkArea(index) {
        return compat.getWorkArea(index);
    }

    getPrimaryIndex() {
        return compat.getPrimaryIndex();
    }

    getMonitorAt(x, y) {
        return compat.getMonitorAt(x, y);
    }

    _scheduleRestack() {
        if (this._destroyed || this._restacking || this._restackId)
            return;
        this._restackId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._restackId = 0;
            this._restack();
            return GLib.SOURCE_REMOVE;
        });
    }

    _scheduleMonitorsChanged() {
        this._scheduleRestack();
        if (this._destroyed || this._monitorsChangedId)
            return;
        this._monitorsChangedId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._monitorsChangedId = 0;
            if (this._destroyed || !this._monitorsChangedCallback)
                return GLib.SOURCE_REMOVE;
            try {
                this._monitorsChangedCallback();
            } catch (error) {
                this._diagnostics.error('host', 'monitor-change handler failed', error);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _restack() {
        if (this._destroyed || !this._usingWindowGroup)
            return;
        const actors = [...this._actors.values()].filter(actor => actor.get_parent() === this._host);
        if (actors.length === 0)
            return;

        this._restacking = true;
        try {
            const windowActors = compat.getWindowActors();
            const desktopActors = windowActors.filter(actor => compat.isDesktopActor(actor));
            let signature;
            if (desktopActors.length > 0) {
                const topDesktop = desktopActors[desktopActors.length - 1];
                let reference = topDesktop;
                for (const actor of actors) {
                    if (actor !== reference)
                        compat.setActorAboveSibling(actor, reference);
                    reference = actor;
                }
                signature = 'above-desktop:' + actors.length + ':' + this._actorLabel(topDesktop);
            } else {
                const firstWindow = windowActors.find(actor => !compat.isDesktopActor(actor));
                if (firstWindow) {
                    for (const actor of actors)
                        compat.setActorBelowSibling(actor, firstWindow);
                    signature = 'below-windows:' + actors.length + ':' + this._actorLabel(firstWindow);
                } else {
                    signature = 'no-windows:' + actors.length;
                }
            }
            if (signature !== this._lastStackSignature) {
                this._lastStackSignature = signature;
                this._diagnostics.log('host', 'stacking ' + signature);
            }
        } catch (e) {
            this._diagnostics.once('host-stack', 'error', 'host', 'could not restack widget actors: ' + e.message);
        } finally {
            this._restacking = false;
        }
    }

    _actorLabel(actor) {
        try {
            const window = compat.getWindowForActor(actor);
            return window ? (window.get_title() || 'untitled') : 'unknown';
        } catch (e) {
            return 'unknown';
        }
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        if (this._restackId) {
            GLib.source_remove(this._restackId);
            this._restackId = 0;
        }
        if (this._monitorsChangedId) {
            GLib.source_remove(this._monitorsChangedId);
            this._monitorsChangedId = 0;
        }
        this._monitorsChangedCallback = null;
        for (const [object, id] of this._signals) {
            try {
                object.disconnect(id);
            } catch (e) {
                // The Shell may already have disposed the signal source.
            }
        }
        this._signals = [];
        for (const actor of this._actors.values()) {
            const parent = actor.get_parent();
            if (parent)
                parent.remove_child(actor);
        }
        this._actors.clear();
        this._host = null;
    }
}
