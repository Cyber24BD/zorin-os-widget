import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

function currentMonitor() {
 const index = global.display.get_current_monitor();
 return Main.layoutManager.monitors[index] ?? Main.layoutManager.primaryMonitor;
}

function actionButton(label, styleClass, callback) {
 const button = new St.Button({
 label,
 style_class: 'zorin-widgets-capture-action ' + styleClass,
 can_focus: true,
 x_expand: true,
 });
 button.connect('clicked', callback);
 return button;
}

export class CaptureOverlay {
 constructor(service) {
 this._service = service;
 this._root = null;
 this._card = null;
 this._stateUnsubscribe = null;
 this._grabbed = false;
 this._statusLabel = null;
 this._statusDot = null;
 this._errorLabel = null;
 this._actionButtons = [];
 this._chromeHidden = false;
 this._chromeUnsubscribe = service.registerChromeHider(hidden => {
 this._chromeHidden = hidden;
 if (this._root)
 this._root.visible = !hidden;
 });
 }

 get isOpen() {
 return Boolean(this._root);
 }

 open() {
 if (this._root)
 return;
 const monitor = currentMonitor();
 if (!monitor)
 return;
 this._monitor = monitor;

 this._root = new St.Widget({
 style_class: 'zorin-widgets-capture-overlay',
 reactive: true,
 can_focus: true,
 x: monitor.x,
 y: monitor.y,
 width: monitor.width,
 height: monitor.height,
 });
 this._root.connect('button-press-event', () => {
 this.close();
 return Clutter.EVENT_STOP;
 });
 this._root.connect('key-press-event', (actor, event) => {
 if (event.get_key_symbol() === Clutter.KEY_Escape) {
 this.close();
 return Clutter.EVENT_STOP;
 }
 return Clutter.EVENT_PROPAGATE;
 });

 const center = new St.Bin({
 x_align: Clutter.ActorAlign.CENTER,
 y_align: Clutter.ActorAlign.CENTER,
 reactive: false,
 width: monitor.width,
 height: monitor.height,
 });
 this._root.add_child(center);

 this._card = new St.BoxLayout({
 vertical: true,
 style_class: 'zorin-widgets-capture-overlay-card',
 reactive: true,
 x_expand: false,
 y_expand: false,
 });
 this._card.connect('button-press-event', () => Clutter.EVENT_STOP);
 center.add_child(this._card);

 const header = new St.BoxLayout({
 x_expand: true,
 y_align: Clutter.ActorAlign.CENTER,
 style_class: 'zorin-widgets-capture-overlay-header',
 });
 const title = new St.Label({
 text: 'Capture',
 style_class: 'zorin-widgets-capture-overlay-title',
 x_expand: true,
 });
 const close = new St.Button({
 style_class: 'zorin-widgets-capture-close icon-button',
 child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 16}),
 can_focus: true,
 });
 close.connect('clicked', () => this.close());
 header.add_child(title);
 header.add_child(close);
 this._card.add_child(header);

 const subtitle = new St.Label({
 text: 'Screenshots, without leaving the app.',
 style_class: 'zorin-widgets-capture-overlay-subtitle',
 });
 this._card.add_child(subtitle);

 const statusRow = new St.BoxLayout({
 style_class: 'zorin-widgets-capture-overlay-status',
 x_expand: true,
 y_align: Clutter.ActorAlign.CENTER,
 });
 this._statusDot = new St.Widget({
 style_class: 'zorin-widgets-capture-status-dot',
 y_align: Clutter.ActorAlign.CENTER,
 });
 this._statusLabel = new St.Label({
 text: 'Ready',
 style_class: 'zorin-widgets-capture-overlay-status-text',
 x_expand: true,
 y_align: Clutter.ActorAlign.CENTER,
 });
 statusRow.add_child(this._statusDot);
 statusRow.add_child(this._statusLabel);
 this._card.add_child(statusRow);

 const shotLabel = new St.Label({text: 'SCREENSHOT', style_class: 'zorin-widgets-capture-section'});
 this._card.add_child(shotLabel);
 const shotRow = new St.BoxLayout({style_class: 'zorin-widgets-capture-action-row'});
 for (const [label, mode, styleClass] of [
 ['Area', 'area', 'capture-primary'],
 ['Full screen', 'screen', ''],
 ['Window', 'window', ''],
 ]) {
 const button = actionButton(label, styleClass, () => {
 this.close();
 this._service.captureScreenshot(mode);
 });
 shotRow.add_child(button);
 this._actionButtons.push(button);
 }
 this._card.add_child(shotRow);

 this._errorLabel = new St.Label({
 text: '',
 style_class: 'zorin-widgets-capture-overlay-error',
 visible: false,
 x_expand: true,
 });
 this._errorLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
 this._card.add_child(this._errorLabel);

 const footer = new St.BoxLayout({
 style_class: 'zorin-widgets-capture-overlay-footer',
 x_expand: true,
 });
 footer.add_child(this._footerButton('Screenshots folder', 'folder-pictures-symbolic',
 () => this._service.openScreenshotFolder()));
 footer.add_child(this._footerButton('Settings', 'emblem-system-symbolic', () => {
 this.close();
 this._service.openPreferences();
 }));
 this._card.add_child(footer);

 const hint = new St.Label({
 text: 'Shortcuts and screenshot options are in Capture settings',
 style_class: 'zorin-widgets-capture-overlay-hint',
 });
 this._card.add_child(hint);

 Main.uiGroup.add_child(this._root);
 Main.uiGroup.set_child_above_sibling(this._root, null);
 try {
 global.stage.grab(this._root);
 this._grabbed = true;
 this._root.grab_key_focus();
 } catch (error) {
 this.close();
 return;
 }

 this._stateUnsubscribe = this._service.connect(state => this._sync(state));
 this._sync(this._service.state);
 }

 close() {
 if (!this._root)
 return;
 this._stateUnsubscribe?.();
 this._stateUnsubscribe = null;
 if (this._grabbed) {
 try {
 global.stage.ungrab();
 } catch (error) {
 // The stage may already have released the grab.
 }
 this._grabbed = false;
 }
 this._root.destroy();
 this._root = null;
 this._card = null;
 this._statusLabel = null;
 this._statusDot = null;
 this._errorLabel = null;
 this._actionButtons = [];
 }

 destroy() {
 this._chromeUnsubscribe?.();
 this._chromeUnsubscribe = null;
 this.close();
 }

 _footerButton(label, iconName, callback) {
 const button = new St.Button({
 style_class: 'zorin-widgets-capture-overlay-footer-button',
 can_focus: true,
 x_expand: true,
 });
 const box = new St.BoxLayout({x_expand: true,
 style_class: 'zorin-widgets-capture-footer-box'});
 box.add_child(new St.Icon({icon_name: iconName, icon_size: 14}));
 box.add_child(new St.Label({text: label, style_class: 'zorin-widgets-capture-footer-label',
 x_expand: true}));
 button.set_child(box);
 button.connect('clicked', callback);
 return button;
 }

 _sync(state) {
 if (!this._root || !this._statusLabel)
 return;
 const busy = state.status !== 'idle';
 let text = 'Ready';
 if (state.status === 'countdown')
 text = 'Capturing in ' + state.countdown + '…';
 else if (state.status === 'capturing')
 text = 'Capturing…';
 else if (state.status === 'selecting')
 text = 'Select an area…';

 this._statusLabel.text = text;
 this._statusDot.style_class = busy
 ? 'zorin-widgets-capture-status-dot zorin-widgets-capture-status-dot-busy'
 : 'zorin-widgets-capture-status-dot';

 for (const button of this._actionButtons) {
 button.reactive = !busy;
 button.opacity = busy ? 140 : 255;
 button.can_focus = !busy;
 }

 if (this._errorLabel) {
 const error = state.error ?? '';
 this._errorLabel.text = error;
 this._errorLabel.visible = error.length > 0;
 }
 }
}
