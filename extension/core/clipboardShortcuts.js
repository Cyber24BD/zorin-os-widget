import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const KEYBINDING = Object.freeze({
    name: 'clipboard-popup-shortcut',
    setting: 'clipboard-popup-shortcut',
});

export class ClipboardShortcuts {
    constructor({ settings, popup, diagnostics = null }) {
        this._settings = settings;
        this._popup = popup;
        this._diagnostics = diagnostics;
        this._registered = false;
        this._unsubscribe = null;
        this._gsettings = null;
    }

    enable() {
        if (this._registered)
            return;
        const gsettings = this._settings?.gsettings;
        if (!gsettings) {
            this._diagnostics?.warn('clipboard',
                'the clipboard shortcut needs the extension settings schema');
            return;
        }
        this._gsettings = gsettings;
        this._add();
        this._registered = true;
        this._unsubscribe = this._settings.connect(key => {
            if (key === KEYBINDING.setting)
                this._rebind();
        });
    }

    destroy() {
        this._unsubscribe?.();
        this._unsubscribe = null;
        this._remove();
        this._registered = false;
        this._gsettings = null;
    }

    _add() {
        if (this._settings.clipboardPopupShortcut?.length === 0)
            return;
        try {
            Main.wm.addKeybinding(KEYBINDING.name, this._gsettings,
                Meta.KeyBindingFlags.NONE, Shell.ActionMode.ALL,
                () => this._activate());
        } catch (error) {
            this._diagnostics?.warn('clipboard',
                'could not register clipboard shortcut: ' + error.message);
        }
    }

    _remove() {
        if (!this._gsettings)
            return;
        try {
            Main.wm.removeKeybinding(KEYBINDING.name);
        } catch (_error) {
            // The binding may never have been registered.
        }
    }

    _rebind() {
        this._remove();
        this._add();
    }

    _activate() {
        try {
            this._popup.toggle();
        } catch (error) {
            this._diagnostics?.error('clipboard', 'shortcut action failed', error);
        }
    }
}
