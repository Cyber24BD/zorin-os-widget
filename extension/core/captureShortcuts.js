import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const KEYBINDING = Object.freeze({
 name: 'capture-overlay-shortcut',
 setting: 'capture-overlay-shortcut',
});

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
 if (this._settings.captureOverlayShortcut?.length === 0)
 return;
 try {
 Main.wm.addKeybinding(KEYBINDING.name, this._gsettings,
 Meta.KeyBindingFlags.NONE, Shell.ActionMode.ALL,
 () => this._activate());
 } catch (error) {
 this._diagnostics?.warn('capture',
 'could not register shortcut ' + KEYBINDING.name + ': ' + error.message);
 }
 }

 _remove() {
 if (!this._gsettings)
 return;
 try {
 Main.wm.removeKeybinding(KEYBINDING.name);
 } catch (error) {
 // The binding may never have been registered.
 }
 }

 _rebind() {
 this._remove();
 this._add();
 }

 _activate() {
 try {
 if (this._overlay.isOpen)
 this._overlay.close();
 else
 this._overlay.open();
 } catch (error) {
 this._diagnostics?.error('capture', 'shortcut action failed', error);
 }
 }
}
