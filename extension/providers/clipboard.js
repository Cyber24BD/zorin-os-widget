import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {
    addEntry,
    normalizeMaxEntries,
    normalizeText,
    parseHistory,
    removeEntry,
    serializeHistory,
    updateEntry,
} from '../core/clipboardModel.js';

const DATA_DIR = 'zorin-desktop-widgets';
const HISTORY_FILE = 'clipboard-history.json';
const READ_DELAY_MS = 80;
const SAVE_DELAY_MS = 350;

function isNotFound(error) {
    try {
        return error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND);
    } catch (_error) {
        return false;
    }
}

export class ClipboardHistoryService {
    constructor({ settings, diagnostics = null }) {
        this._settings = settings;
        this._diagnostics = diagnostics;
        this._entries = [];
        this._handlers = new Set();
        this._selection = null;
        this._ownerChangedId = 0;
        this._settingsUnsubscribe = null;
        this._readTimer = 0;
        this._saveTimer = 0;
        this._enabled = false;
        this._destroyed = false;
        this._path = GLib.build_filenamev([GLib.get_user_data_dir(), DATA_DIR, HISTORY_FILE]);
    }

    get entries() {
        return this._entries;
    }

    get paused() {
        return Boolean(this._settings?.clipboardPaused);
    }

    enable() {
        if (this._enabled || this._destroyed)
            return;
        this._enabled = true;
        this._load();

        try {
            this._selection = global.display.get_selection?.() ?? null;
            if (this._selection) {
                this._ownerChangedId = this._selection.connect('owner-changed',
                    (_selection, selectionType) => {
                        if (selectionType !== Meta.SelectionType.SELECTION_CLIPBOARD)
                            return;
                        this._queueRead();
                    });
            } else {
                this._diagnostics?.warn('clipboard',
                    'Mutter selection API is unavailable; history will not update');
            }
        } catch (error) {
            this._diagnostics?.warn('clipboard',
                'could not monitor the clipboard: ' + error.message);
        }

        this._settingsUnsubscribe = this._settings?.connect(key => {
            this._onSettingChanged(key);
        }) ?? null;
        this._emit();
    }

    connect(callback) {
        if (typeof callback !== 'function')
            return () => {};
        this._handlers.add(callback);
        return () => this._handlers.delete(callback);
    }

    useEntry(value) {
        const text = normalizeText(value);
        if (!text)
            return false;

        try {
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
        } catch (error) {
            this._diagnostics?.warn('clipboard',
                'could not write to the clipboard: ' + error.message);
            return false;
        }

        this._entries = addEntry(this._entries, text, {
            maxEntries: this._maxEntries,
            now: Date.now(),
        });
        this._emit();
        this._scheduleSave();
        return true;
    }

    remove(value) {
        const text = normalizeText(value);
        if (!text)
            return;
        const next = removeEntry(this._entries, text);
        if (next === this._entries)
            return;
        this._entries = next;
        this._emit();
        this._scheduleSave();
    }

    update(oldValue, newValue) {
        const next = updateEntry(this._entries, oldValue, newValue, {
            maxEntries: this._maxEntries,
            now: Date.now(),
        });
        if (next === this._entries)
            return false;
        const nextText = normalizeText(newValue);
        if (!nextText)
            return false;
        try {
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, nextText);
        } catch (error) {
            this._diagnostics?.warn('clipboard',
                'could not write updated text to the clipboard: ' + error.message);
        }
        this._entries = next;
        this._emit();
        this._scheduleSave();
        return true;
    }

    clear() {
        if (this._entries.length === 0)
            return;
        this._entries = [];
        this._emit();
        this._scheduleSave();
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;

        if (this._readTimer) {
            GLib.source_remove(this._readTimer);
            this._readTimer = 0;
        }
        if (this._saveTimer) {
            GLib.source_remove(this._saveTimer);
            this._saveTimer = 0;
        }
        this._saveNow();

        this._settingsUnsubscribe?.();
        this._settingsUnsubscribe = null;

        if (this._selection && this._ownerChangedId) {
            try {
                this._selection.disconnect(this._ownerChangedId);
            } catch (_error) {
                // The selection object may already be gone during logout.
            }
        }
        this._ownerChangedId = 0;
        this._selection = null;
        this._handlers.clear();
        this._entries = [];
        this._enabled = false;
    }

    get _maxEntries() {
        return normalizeMaxEntries(this._settings?.clipboardMaxEntries);
    }

    _load() {
        try {
            const [ok, bytes] = GLib.file_get_contents(this._path);
            if (!ok)
                return;
            const parsed = JSON.parse(new TextDecoder().decode(bytes));
            if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
                this._diagnostics?.warn('clipboard',
                    'stored clipboard history has an unsupported format; starting empty');
                return;
            }
            this._entries = parseHistory(parsed, { maxEntries: this._maxEntries });
        } catch (error) {
            if (!isNotFound(error))
                this._diagnostics?.warn('clipboard',
                    'could not read clipboard history: ' + error.message);
        }
    }

    _queueRead() {
        if (this._destroyed || !this._enabled || this.paused)
            return;
        if (this._readTimer) {
            GLib.source_remove(this._readTimer);
            this._readTimer = 0;
        }
        this._readTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, READ_DELAY_MS, () => {
            this._readTimer = 0;
            this._readClipboard();
            return GLib.SOURCE_REMOVE;
        });
    }

    _readClipboard() {
        if (this._destroyed || !this._enabled || this.paused)
            return;
        try {
            St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD,
                (_clipboard, text) => {
                    if (this._destroyed || this.paused)
                        return;
                    this._captureText(text);
                });
        } catch (error) {
            this._diagnostics?.warn('clipboard',
                'could not read the clipboard: ' + error.message);
        }
    }

    _captureText(value) {
        const text = normalizeText(value);
        if (!text)
            return;
        if (this._entries[0]?.text === text)
            return;

        this._entries = addEntry(this._entries, text, {
            maxEntries: this._maxEntries,
            now: Date.now(),
        });
        this._emit();
        this._scheduleSave();
    }

    _onSettingChanged(key) {
        if (this._destroyed)
            return;
        if (key === 'clipboard-paused') {
            if (this.paused && this._readTimer) {
                GLib.source_remove(this._readTimer);
                this._readTimer = 0;
            }
            this._emit();
        } else if (key === 'clipboard-max-entries') {
            const maxEntries = this._maxEntries;
            if (this._entries.length > maxEntries) {
                this._entries = this._entries.slice(0, maxEntries);
                this._emit();
                this._scheduleSave();
            }
        }
    }

    _emit() {
        for (const callback of [...this._handlers]) {
            try {
                callback();
            } catch (error) {
                this._diagnostics?.error('clipboard', 'history listener failed', error);
            }
        }
    }

    _scheduleSave() {
        if (!this._enabled || this._destroyed || this._saveTimer)
            return;
        this._saveTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_DELAY_MS, () => {
            this._saveTimer = 0;
            this._saveNow();
            return GLib.SOURCE_REMOVE;
        });
    }

    _saveNow() {
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(this._path), 0o700);
            const document = serializeHistory(this._entries);
            const bytes = new TextEncoder().encode(JSON.stringify(document) + '\n');
            if (!GLib.file_set_contents(this._path, bytes)) {
                this._diagnostics?.warn('clipboard', 'could not write clipboard history');
                return;
            }
            try {
                Gio.File.new_for_path(this._path).set_attribute_uint32(
                    'unix::mode', 0o600, Gio.FileQueryInfoFlags.NONE, null);
            } catch (_error) {
                // File permissions are best-effort on unusual filesystems.
            }
        } catch (error) {
            this._diagnostics?.warn('clipboard',
                'could not save clipboard history: ' + error.message);
        }
    }
}
