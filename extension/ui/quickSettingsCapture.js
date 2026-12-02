import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {audioModeLabel} from '../providers/captureUtils.js';

const AUDIO_CHOICES = [
    ['none', 'No audio'],
    ['microphone', 'Microphone'],
    ['system', 'System audio'],
    ['both', 'Microphone + system'],
];

function addMenuItem(menu, label, callback) {
    const item = new PopupMenu.PopupMenuItem(label);
    item.connect('activate', () => {
        menu.close();
        callback();
    });
    menu.addMenuItem(item);
    return item;
}

function addHeading(menu, label) {
    const item = new PopupMenu.PopupMenuItem(label);
    item.setSensitive(false);
    item.actor.add_style_class_name('zorin-widgets-capture-menu-heading');
    menu.addMenuItem(item);
    return item;
}

function addSubMenu(menu, label) {
    const sub = new PopupMenu.PopupSubMenuMenuItem(label);
    menu.addMenuItem(sub);
    return sub;
}

const CaptureToggle = GObject.registerClass(
class CaptureToggle extends QuickSettings.QuickMenuToggle {
    constructor(service) {
        super({
            title: 'Capture',
            subtitle: 'Screenshots and recordings',
            iconName: 'camera-photo-symbolic',
            toggleMode: false,
        });
        this._service = service;
        this._stopItem = null;
        this._audioItems = new Map();
        this._stateUnsubscribe = null;

        this.menu.setHeader('camera-photo-symbolic', 'Capture',
            'Screenshots and screen recordings');
        this._buildMenu();
        this._stateUnsubscribe = service.connect(state => this._sync(state));
    }

    _buildMenu() {
        addHeading(this.menu, 'Screenshot');
        addMenuItem(this.menu, 'Area…', () => this._service.captureScreenshot('area'));
        addMenuItem(this.menu, 'Full screen', () => this._service.captureScreenshot('screen'));
        addMenuItem(this.menu, 'Focused window', () => this._service.captureScreenshot('window'));
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        addHeading(this.menu, 'Record');
        addMenuItem(this.menu, 'Record screen', () => this._service.startRecording());
        addMenuItem(this.menu, 'Record area…', () => this._service.startRecordingArea());
        this._stopItem = addMenuItem(this.menu, 'Stop recording', () => this._service.stopRecording());
        this._stopItem.visible = false;
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const audio = addSubMenu(this.menu, 'Audio source');
        for (const [mode, label] of AUDIO_CHOICES) {
            const item = new PopupMenu.PopupMenuItem(label);
            item.connect('activate', () => {
                this._service.setOption('captureAudioMode', mode);
                this.menu.close();
            });
            audio.menu.addMenuItem(item);
            this._audioItems.set(mode, item);
        }

        addMenuItem(this.menu, 'Screenshots folder', () => this._service.openScreenshotFolder());
        addMenuItem(this.menu, 'Recordings folder', () => this._service.openRecordingFolder());
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        addMenuItem(this.menu, 'Capture settings…', () => this._service.openPreferences());
    }

    _sync(state) {
        if (!this._stopItem)
            return;
        const recording = state.status === 'recording';
        const busy = state.status !== 'idle';
        this._stopItem.visible = recording || state.status === 'processing';
        this._stopItem.setSensitive(recording);
        this.subtitle = recording
            ? 'Recording ' + this._formatElapsed(state.elapsedSeconds)
            : (busy ? 'Working…' : 'Screenshots and recordings');
        this.checked = recording;
        for (const [mode, item] of this._audioItems) {
            item.setOrnament(mode === state.audioMode
                ? PopupMenu.Ornament.CHECK
                : PopupMenu.Ornament.NONE);
        }
        if (this.menu.isOpen)
            this.menu.setHeader('camera-photo-symbolic', 'Capture',
                'Audio: ' + audioModeLabel(state.audioMode));
    }

    _formatElapsed(seconds) {
        const value = Math.max(0, Math.floor(seconds || 0));
        const minutes = Math.floor(value / 60);
        return String(minutes).padStart(2, '0') + ':' + String(value % 60).padStart(2, '0');
    }

    destroy() {
        this._stateUnsubscribe?.();
        this._stateUnsubscribe = null;
        this._audioItems.clear();
        super.destroy();
    }
});

export const CaptureIndicator = GObject.registerClass(
class CaptureIndicator extends QuickSettings.SystemIndicator {
    constructor(service) {
        super();
        this._service = service;
        this._icon = this._addIndicator();
        this._icon.icon_name = 'camera-photo-symbolic';
        this._toggle = new CaptureToggle(service);
        this.quickSettingsItems.push(this._toggle);
        this._stateUnsubscribe = service.connect(state => this._sync(state));
        this._shown = true;
    }

    _sync(state) {
        const recording = state.status === 'recording';
        this._icon.icon_name = recording ? 'media-record-symbolic' : 'camera-photo-symbolic';
        if (recording)
            this._icon.add_style_class_name('zorin-widgets-capture-indicator-recording');
        else
            this._icon.remove_style_class_name('zorin-widgets-capture-indicator-recording');
    }

    setShown(shown) {
        this._shown = Boolean(shown);
        this._icon.visible = this._shown;
        this._toggle.visible = this._shown;
    }

    destroy() {
        this._stateUnsubscribe?.();
        this._stateUnsubscribe = null;
        const toggle = this._toggle;
        this._toggle = null;
        if (toggle)
            toggle.destroy();
        if (this.get_parent())
            this.get_parent().remove_child(this);
        super.destroy();
    }
});
