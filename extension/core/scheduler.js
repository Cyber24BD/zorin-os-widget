import GLib from 'gi://GLib';

export class Scheduler {
    constructor({ diagnostics = null } = {}) {
        this._diagnostics = diagnostics;
        this._providers = new Map();
        this._destroyed = false;
    }

    registerProvider(id, { intervalMs = 5000, collect } = {}) {
        if (this._destroyed)
            throw new Error('scheduler is destroyed');
        if (this._providers.has(id))
            throw new Error('provider already registered: ' + id);
        if (typeof collect !== 'function')
            throw new Error('provider ' + id + ' has no collect function');
        this._providers.set(id, {
            id,
            intervalMs: Math.max(1000, Math.round(intervalMs)),
            collect,
            subscribers: new Set(),
            timerId: 0,
            running: false,
            busy: false,
            generation: 0,
            lastData: null,
        });
    }

    subscribe(id, listener) {
        if (this._destroyed || typeof listener !== 'function')
            return () => {};
        const provider = this._providers.get(id);
        if (!provider)
            throw new Error('unknown provider: ' + id);
        provider.subscribers.add(listener);
        if (!provider.running)
            this._start(provider);
        else if (provider.lastData !== null)
            this._callListener(listener, provider.lastData);
        return () => this._unsubscribe(provider, listener);
    }

    setInterval(id, intervalMs) {
        const provider = this._providers.get(id);
        if (!provider)
            return false;
        const next = Math.max(1000, Math.round(intervalMs));
        if (provider.intervalMs === next)
            return true;
        provider.intervalMs = next;
        if (provider.timerId) {
            GLib.source_remove(provider.timerId);
            provider.timerId = 0;
        }
        if (provider.running && !provider.busy)
            this._arm(provider);
        return true;
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        for (const provider of this._providers.values()) {
            provider.running = false;
            provider.generation++;
            provider.subscribers.clear();
            if (provider.timerId) {
                GLib.source_remove(provider.timerId);
                provider.timerId = 0;
            }
        }
        this._providers.clear();
    }

    _start(provider) {
        if (provider.running || this._destroyed)
            return;
        provider.running = true;
        provider.generation++;
        this._collect(provider);
    }

    _collect(provider) {
        if (this._destroyed || !provider.running)
            return;
        const generation = provider.generation;
        provider.busy = true;
        Promise.resolve()
            .then(() => provider.collect())
            .then(data => {
                if (this._destroyed || !provider.running || generation !== provider.generation)
                    return;
                provider.lastData = data;
                for (const listener of [...provider.subscribers])
                    this._callListener(listener, data);
            })
            .catch(error => {
                if (this._destroyed || !provider.running || generation !== provider.generation)
                    return;
                this._diagnostics?.once('provider-' + provider.id, 'error', 'scheduler',
                    'provider ' + provider.id + ' failed: ' + error.message);
            })
            .finally(() => {
                provider.busy = false;
                if (!this._destroyed && provider.running && generation === provider.generation)
                    this._arm(provider);
            });
    }

    _arm(provider) {
        if (this._destroyed || !provider.running || provider.timerId)
            return;
        provider.timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, provider.intervalMs, () => {
            provider.timerId = 0;
            if (this._destroyed || !provider.running)
                return GLib.SOURCE_REMOVE;
            this._collect(provider);
            return GLib.SOURCE_REMOVE;
        });
    }

    _unsubscribe(provider, listener) {
        provider.subscribers.delete(listener);
        if (provider.subscribers.size > 0)
            return;
        provider.running = false;
        provider.generation++;
        provider.lastData = null;
        if (provider.timerId) {
            GLib.source_remove(provider.timerId);
            provider.timerId = 0;
        }
    }

    _callListener(listener, data) {
        try {
            listener(data);
        } catch (error) {
            this._diagnostics?.error('scheduler', 'provider subscriber failed', error);
        }
    }
}
