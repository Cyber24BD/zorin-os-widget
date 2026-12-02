const LOG_PREFIX = '[zorin-widgets]';
const MAX_EVENTS = 80;
const RATE_LIMIT_MS = 60_000;

export class Diagnostics {
    constructor() {
        this._errors = new Map();
        this._events = [];
        this._startedAt = Date.now();
    }

    log(scope, message) {
        console.log(LOG_PREFIX + '[' + scope + '] ' + message);
    }

    warn(scope, message) {
        this._remember('warn', scope, message);
        console.warn(LOG_PREFIX + '[' + scope + '] ' + message);
    }

    error(scope, message, error) {
        const detail = error ? ': ' + this._formatError(error) : '';
        this._remember('error', scope, message + detail);
        console.error(LOG_PREFIX + '[' + scope + '] ' + message + detail);
    }

    once(key, level, scope, message) {
        const now = Date.now();
        const last = this._errors.get(key);
        if (last && now - last.at < RATE_LIMIT_MS)
            return;
        this._errors.set(key, { at: now, message });
        if (level === 'error')
            this.error(scope, message);
        else
            this.warn(scope, message);
    }

    _remember(level, scope, message) {
        const now = Date.now();
        this._events.push({ level, scope, message, at: now });
        if (this._events.length > MAX_EVENTS)
            this._events.shift();
    }

    _formatError(error) {
        if (!error)
            return 'unknown error';
        return error.message || String(error);
    }

    snapshot() {
        return {
            uptimeMs: Date.now() - this._startedAt,
            errorKeys: this._errors.size,
            recent: this._events.slice(-20),
        };
    }
}
