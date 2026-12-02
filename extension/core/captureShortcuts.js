import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const KEYBINDINGS = Object.freeze([
    {
        name: 'capture-overlay-shortcut',
        setting: 'capture-overlay-shortcut',
        handler: 'overlay',
    },
    {
        name: 'capture-record-shortcut',
        setting: 'capture-record-shortcut',
        handler: 'record',
    },
]);

export class CaptureShortcuts {
    constructor({settings, service, overlay, diagnostics = null}) {
        this._settings = settings;
        this._service = service;
        this._overlay = overlay;
        this._diagnostics = diagnostics;
        this._registered = false;
        this._unsubscribe = null;
    }

    enable() {
        if (this._registered)
            return;
        const gsettings = this._settings?.gsettings;
        if (!gsettings) {
            this._diagnostics?.warn('capture', 'shortcuts need the extension settings schema');
            return;
        }
        this._gsettings = gsettings;
        this._addAll();
        this._registered = true;
        this._unsubscribe = this._settings.connect(key => {
            if (KEYBINDINGS.some(binding => binding.setting === key))
                this._rebind();
        });
    }

    destroy() {
        this._unsubscribe?.();
        this._unsubscribe = null;
        this._removeAll();
        this._registered = false;
        this._gsettings = null;
    }

    _addAll() {
        for (const binding of KEYBINDINGS) {
            if (this._settings[binding.setting === 'capture-overlay-shortcut'
                ? 'captureOverlayShortcut' : 'captureRecordShortcut']?.length === 0)
                continue;
            try {
                Main.wm.addKeybinding(binding.name, this._gsettings,
                    Meta.KeyBindingFlags.NONE, Shell.ActionMode.ALL,
                    () => this._activate(binding.handler));
            } catch (error) {
                this._diagnostics?.warn('capture',
                    'could not register shortcut ' + binding.name + ': ' + error.message);
            }
        }
    }

    _removeAll() {
        if (!this._gsettings)
            return;
        for (const binding of KEYBINDINGS) {
            try {
                Main.wm.removeKeybinding(binding.name);
            } catch (error) {
                // The binding may never have been registered.
            }
        }
    }

    _rebind() {
        this._removeAll();
        this._addAll();
    }

    _activate(handler) {
        try {
            if (handler === 'overlay') {
                if (this._overlay.isOpen)
                    this._overlay.close();
                else
                    this._overlay.open();
            } else if (handler === 'record') {
                this._service.toggleRecording();
            }
        } catch (error) {
            this._diagnostics?.error('capture', 'shortcut action failed', error);
        }
    }
}
