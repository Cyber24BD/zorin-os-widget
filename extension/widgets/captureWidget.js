import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const DEFAULT_SETTINGS = Object.freeze({
    showTitle: true,
    showFolders: true,
    showLastCapture: true,
    compact: false,
});

function validateSettings(raw) {
    const settings = { ...DEFAULT_SETTINGS };
    if (raw && typeof raw === 'object') {
        for (const key of Object.keys(DEFAULT_SETTINGS)) {
            if (typeof raw[key] === 'boolean')
                settings[key] = raw[key];
        }
    }
    return settings;
}

function basename(path) {
    return String(path ?? '').split('/').pop() || '';
}

class CaptureView {
    constructor({settings, diagnostics, capture}) {
        this._diagnostics = diagnostics;
        this._capture = capture;
        this._settings = validateSettings(settings);
        this._running = false;
        this._destroyed = false;
        this._stateUnsubscribe = null;
        this._menu = null;
        this._menuManager = null;
        this._buttons = [];

        this._status = new St.Label({
            text: 'Ready',
            style_class: 'zorin-widgets-capture-status',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
        });
        this._title = new St.Label({
            text: 'CAPTURE',
            style_class: 'zorin-widgets-capture-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._gear = new St.Button({
            style_class: 'zorin-widgets-capture-gear icon-button',
            child: new St.Icon({icon_name: 'emblem-system-symbolic', icon_size: 15}),
            can_focus: true,
        });
        this._gear.connect('clicked', () => this._openMenu());

        const header = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'zorin-widgets-capture-header',
        });
        header.add_child(this._title);
        header.add_child(this._gear);

        this._last = new St.Label({
            text: 'No screenshots yet',
            style_class: 'zorin-widgets-capture-last',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
        });
        this._last.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;

        this._folders = new St.BoxLayout({
            x_expand: true,
            style_class: 'zorin-widgets-capture-folders',
        });
        this._folderScreenshots = this._folderButton('Screenshots', 'folder-pictures-symbolic',
            () => this._capture?.openScreenshotFolder());
        this._folders.add_child(this._folderScreenshots);

        this._screenshotLabel = new St.Label({
            text: 'SCREENSHOT',
            style_class: 'zorin-widgets-capture-section',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
        });
        this._screenshotLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        const screenshotRow = new St.BoxLayout({
            x_expand: true,
            style_class: 'zorin-widgets-capture-row',
        });
        this._shotArea = this._actionButton('Area', 'screenshot-ui-area-symbolic',
            () => this._capture?.captureScreenshot('area'));
        this._shotScreen = this._actionButton('Screen', 'screenshot-ui-screen-symbolic',
            () => this._capture?.captureScreenshot('screen'));
        this._shotWindow = this._actionButton('Window', 'focus-windows-symbolic',
            () => this._capture?.captureScreenshot('window'));
        screenshotRow.add_child(this._shotArea);
        screenshotRow.add_child(this._shotScreen);
        screenshotRow.add_child(this._shotWindow);

        this.actor = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            y_expand: true,
            style_class: 'zorin-widgets-capture-content',
        });
        this.actor.add_child(header);
        this.actor.add_child(this._status);
        this.actor.add_child(this._screenshotLabel);
        this.actor.add_child(screenshotRow);
        this.actor.add_child(this._last);
        this.actor.add_child(this._folders);

        this._buttons = [this._shotArea, this._shotScreen, this._shotWindow];
        this._applySettings();
        this._sync();
    }

    get running() {
        return this._running;
    }

    start() {
        if (this._running || this._destroyed)
            return;
        this._running = true;
        if (this._capture)
            this._stateUnsubscribe = this._capture.connect(state => this._sync(state));
        this._sync();
    }

    stop() {
        this._running = false;
        this._stateUnsubscribe?.();
        this._stateUnsubscribe = null;
        this._closeMenu();
    }

    setSettings(raw) {
        if (this._destroyed)
            return;
        this._settings = validateSettings(raw);
        this._applySettings();
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this.stop();
        this._menu?.destroy();
        this._menu = null;
        if (this.actor) {
            this.actor.destroy();
            this.actor = null;
        }
        this._buttons = [];
        this._status = null;
        this._title = null;
        this._gear = null;
        this._last = null;
        this._screenshotLabel = null;
        this._folders = null;
        this._folderScreenshots = null;
        this._shotArea = null;
        this._shotScreen = null;
        this._shotWindow = null;
    }

    _actionButton(label, iconName, callback, extraClass = '') {
        const button = new St.Button({
            style_class: 'zorin-widgets-capture-action ' + extraClass,
            x_expand: true,
            can_focus: true,
        });
        const box = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'zorin-widgets-capture-action-box',
        });
        box.add_child(new St.Icon({
            icon_name: iconName,
            icon_size: 15,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'zorin-widgets-capture-action-icon',
        }));
        box.add_child(new St.Label({
            text: label,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.CENTER,
            style_class: 'zorin-widgets-capture-action-label',
        }));
        button.set_child(box);
        button.connect('clicked', callback);
        return button;
    }

    _folderButton(label, iconName, callback) {
        const button = new St.Button({
            style_class: 'zorin-widgets-capture-folder-button',
            x_expand: true,
            can_focus: true,
        });
        const box = new St.BoxLayout({x_expand: true, y_align: Clutter.ActorAlign.CENTER,
            style_class: 'zorin-widgets-capture-folder-box'});
        box.add_child(new St.Icon({icon_name: iconName, icon_size: 14, y_align: Clutter.ActorAlign.CENTER}));
        box.add_child(new St.Label({text: label, x_expand: true, y_align: Clutter.ActorAlign.CENTER,
            style_class: 'zorin-widgets-capture-folder-label'}));
        button.set_child(box);
        button.connect('clicked', callback);
        return button;
    }

    _sync(state = this._capture?.state ?? null) {
        if (this._destroyed || !this.actor)
            return;
        const status = state?.status ?? 'idle';
        const busy = status !== 'idle';

        if (status === 'countdown')
            this._status.text = 'Capturing in ' + state.countdown + '…';
        else if (status === 'selecting')
            this._status.text = 'Select an area…';
        else if (status === 'capturing')
            this._status.text = 'Capturing…';
        else
            this._status.text = state?.error ?? 'Ready';

        this._status.style_class = 'zorin-widgets-capture-status';
        if (state?.lastCapture)
            this._last.text = 'Screenshot · ' + basename(state.lastCapture.path);
        else
            this._last.text = 'No screenshots yet';

        for (const button of this._buttons) {
            button.reactive = !busy;
            button.opacity = busy ? 140 : 255;
        }
        this._gear.reactive = !busy;
        this._gear.opacity = busy ? 140 : 255;
        this._last.visible = this._settings.showLastCapture;
        this._folders.visible = this._settings.showFolders;
    }

    _applySettings() {
        if (this._destroyed || !this.actor)
            return;
        this._title.visible = this._settings.showTitle;
        this.actor.style_class = this._settings.compact
            ? 'zorin-widgets-capture-content zorin-widgets-compact'
            : 'zorin-widgets-capture-content';
        this._last.visible = this._settings.showLastCapture;
        this._folders.visible = this._settings.showFolders;
    }

    _openMenu() {
        if (!this._capture || this._destroyed || !this._running)
            return;
        this._closeMenu();
        const menu = new PopupMenu.PopupMenu(this._gear, 0.5, St.Side.TOP);
        menu.actor.add_style_class_name('zorin-widgets-capture-menu');
        this._menu = menu;
        this._menuManager = new PopupMenu.PopupMenuManager(this._gear);
        this._menuManager.addMenu(menu);

        this._addHeading(menu, 'QUICK OPTIONS');
        this._addSwitch(menu, 'Copy screenshots',
            this._getOption('captureScreenshotCopy'), 'captureScreenshotCopy');
        this._addSwitch(menu, 'Screenshot cursor',
            this._getOption('captureScreenshotCursor'), 'captureScreenshotCursor');

        const delay = new PopupMenu.PopupSubMenuMenuItem('Screenshot delay');
        for (const [value, label] of [[0, 'Off'], [3, '3 seconds'], [5, '5 seconds'], [10, '10 seconds']]) {
            const item = new PopupMenu.PopupMenuItem(label);
            item.setOrnament(this._getOption('captureScreenshotDelay') === value
                ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            item.connect('activate', () => {
                this._capture.setOption('captureScreenshotDelay', value);
                this._closeMenu();
            });
            delay.menu.addMenuItem(item);
        }
        menu.addMenuItem(delay);

        this._addSwitch(menu, 'Floating capture button',
            this._getOption('captureFloatingButton'), 'captureFloatingButton');

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addAction(menu, 'Screenshots folder', () => this._capture.openScreenshotFolder());
        this._addAction(menu, 'Screenshot settings…', () => this._capture.openPreferences());

        Main.uiGroup.add_child(menu.actor);
        Main.uiGroup.set_child_above_sibling(menu.actor, null);
        menu.open();
    }

    _getOption(key) {
        return this._capture?.getOption(key);
    }

    _addHeading(menu, label) {
        const item = new PopupMenu.PopupMenuItem(label);
        item.setSensitive(false);
        item.actor.add_style_class_name('zorin-widgets-capture-menu-heading');
        menu.addMenuItem(item);
    }

    _addSwitch(menu, label, checked, key) {
        const item = new PopupMenu.PopupSwitchMenuItem(label, Boolean(checked));
        item.connect('toggled', (actor, state) => {
            this._capture?.setOption(key, state);
        });
        menu.addMenuItem(item);
        return item;
    }

    _addAction(menu, label, callback) {
        const item = new PopupMenu.PopupMenuItem(label);
        item.connect('activate', () => {
            this._closeMenu();
            callback();
        });
        menu.addMenuItem(item);
    }

    _closeMenu() {
        if (!this._menu)
            return;
        this._menuManager?.removeMenu(this._menu);
        this._menu.destroy();
        this._menu = null;
        this._menuManager = null;
    }
}

export const captureWidgetDefinition = {
    id: 'capture',
    name: 'Capture',
    version: 1,
    apiVersion: 1,
    category: 'system',
    description: 'Take area, full-screen, and window screenshots.',
    defaultSize: {width: 330, height: 230},
    minSize: {width: 300, height: 200},
    maxSize: {width: 520, height: 420},
    defaultSettings: DEFAULT_SETTINGS,
    validateSettings,
    create: ({settings, diagnostics, capture}) => new CaptureView({settings, diagnostics, capture}),
};
