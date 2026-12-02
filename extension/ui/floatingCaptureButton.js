import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

export class FloatingCaptureButton {
    constructor({service, settings, onActivate = null}) {
        this._service = service;
        this._settings = settings;
        this._onActivate = onActivate;
        this._actor = null;
        this._label = null;
        this._dot = null;
        this._icon = null;
        this._state = service.state;
        this._stateUnsubscribe = null;
        this._chromeHidden = false;
        this._settingVisible = settings.captureFloatingButton;
        this._pressed = false;
        this._moved = false;
        this._press = null;
        this._dragPosition = null;
        this._grabbed = false;

        this._build();
        this._stateUnsubscribe = service.connect(state => this._sync(state));
        this._settingsUnsubscribe = settings.connect(key => {
            if (key === 'capture-floating-button') {
                this._settingVisible = settings.captureFloatingButton;
                this._syncVisibility();
            }
        });
        this._chromeUnsubscribe = service.registerChromeHider(hidden => {
            this._chromeHidden = hidden;
            this._syncVisibility();
        });
    }

    _build() {
        this._dot = new St.Widget({
            style_class: 'zorin-widgets-capture-floating-dot',
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._icon = new St.Icon({
            icon_name: 'camera-photo-symbolic',
            icon_size: 16,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._label = new St.Label({
            text: 'Capture',
            style_class: 'zorin-widgets-capture-floating-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const box = new St.BoxLayout({
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'zorin-widgets-capture-floating-box',
        });
        box.add_child(this._dot);
        box.add_child(this._icon);
        box.add_child(this._label);

        this._actor = new St.Bin({
            child: box,
            style_class: 'zorin-widgets-capture-floating',
            reactive: true,
            track_hover: true,
            can_focus: true,
            x_expand: false,
            y_expand: false,
        });
        this._actor.connect('button-press-event', (actor, event) => this._onPress(event));
        this._actor.connect('motion-event', (actor, event) => this._onMotion(event));
        this._actor.connect('button-release-event', (actor, event) => this._onRelease(event));

        Main.uiGroup.add_child(this._actor);
        Main.uiGroup.set_child_above_sibling(this._actor, null);
        this._position();
        this._syncVisibility();
    }

    _monitor() {
        const index = Main.layoutManager.primaryIndex ?? 0;
        const monitor = Main.layoutManager.monitors[index] ?? Main.layoutManager.primaryMonitor;
        const area = Main.layoutManager.getWorkAreaForMonitor?.(index) ?? monitor;
        return {monitor, area};
    }

    _position() {
        if (!this._actor)
            return;
        const {area} = this._monitor();
        if (!area)
            return;
        const width = this._actor.get_width() || 128;
        const height = this._actor.get_height() || 42;
        let x = this._settings.captureFloatingX;
        let y = this._settings.captureFloatingY;
        if (x < 0 || y < 0) {
            x = area.x + area.width - width - 24;
            y = area.y + area.height - height - 34;
        }
        this._actor.set_position(
            clamp(Math.round(x), area.x, Math.max(area.x, area.x + area.width - width)),
            clamp(Math.round(y), area.y, Math.max(area.y, area.y + area.height - height)));
    }

    _onPress(event) {
        if (event.get_button() !== 1)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        this._pressed = true;
        this._moved = false;
        this._press = {
            x,
            y,
            actorX: this._actor.x,
            actorY: this._actor.y,
        };
        try {
            global.stage.grab(this._actor);
            this._grabbed = true;
        } catch (error) {
            this._grabbed = false;
        }
        return Clutter.EVENT_STOP;
    }

    _onMotion(event) {
        if (!this._pressed || !this._press)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        const deltaX = x - this._press.x;
        const deltaY = y - this._press.y;
        if (Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3)
            this._moved = true;
        if (!this._moved)
            return Clutter.EVENT_STOP;
        const {area} = this._monitor();
        const width = this._actor.get_width() || 128;
        const height = this._actor.get_height() || 42;
        const nextX = clamp(Math.round(this._press.actorX + deltaX),
            area.x, Math.max(area.x, area.x + area.width - width));
        const nextY = clamp(Math.round(this._press.actorY + deltaY),
            area.y, Math.max(area.y, area.y + area.height - height));
        this._actor.set_position(nextX, nextY);
        this._dragPosition = {x: nextX, y: nextY};
        return Clutter.EVENT_STOP;
    }

    _onRelease(event) {
        if (event.get_button() !== 1 || !this._pressed)
            return Clutter.EVENT_PROPAGATE;
        this._pressed = false;
        const clicked = !this._moved;
        if (this._moved && this._dragPosition) {
            this._settings.set('captureFloatingX', this._dragPosition.x);
            this._settings.set('captureFloatingY', this._dragPosition.y);
        }
        this._press = null;
        this._moved = false;
        this._dragPosition = null;
        if (this._grabbed) {
            try {
                global.stage.ungrab();
            } catch (error) {
                // The stage may have released the grab already.
            }
            this._grabbed = false;
        }
        if (clicked)
            this._activate();
        return Clutter.EVENT_STOP;
    }

    _activate() {
        const state = this._service.state;
        if (state.status === 'recording') {
            this._service.stopRecording();
            return;
        }
        if (state.status !== 'idle')
            return;
        this._onActivate?.();
    }

    setOnActivate(callback) {
        this._onActivate = callback;
    }

    _sync(state) {
        this._state = state;
        if (!this._actor)
            return;
        const recording = state.status === 'recording';
        const countdown = state.status === 'countdown';
        const processing = state.status === 'processing';
        const busy = state.status === 'capturing' || state.status === 'selecting';

        this._dot.visible = recording;
        this._icon.visible = !recording && !countdown;
        if (recording) {
            this._label.text = this._formatElapsed(state.elapsedSeconds);
            this._actor.add_style_class_name('zorin-widgets-capture-floating-recording');
            this._actor.remove_style_class_name('zorin-widgets-capture-floating-busy');
        } else if (countdown) {
            this._label.text = String(state.countdown);
            this._actor.remove_style_class_name('zorin-widgets-capture-floating-recording');
            this._actor.add_style_class_name('zorin-widgets-capture-floating-busy');
        } else if (processing) {
            this._label.text = 'Saving…';
            this._actor.remove_style_class_name('zorin-widgets-capture-floating-recording');
            this._actor.add_style_class_name('zorin-widgets-capture-floating-busy');
        } else {
            this._label.text = 'Capture';
            this._actor.remove_style_class_name('zorin-widgets-capture-floating-recording');
            this._actor.remove_style_class_name('zorin-widgets-capture-floating-busy');
        }
        this._actor.reactive = !busy;
        this._actor.opacity = busy ? 0 : 255;
        this._syncVisibility();
    }

    _syncVisibility() {
        if (!this._actor)
            return;
        const status = this._state.status;
        const hiddenByStatus = status === 'selecting' || status === 'capturing' ||
            status === 'processing';
        const visible = this._settingVisible && !this._chromeHidden && !hiddenByStatus;
        this._actor.visible = visible;
        this._actor.reactive = visible && status !== 'processing';
        this._actor.opacity = visible ? 255 : 0;
        if (visible)
            this._position();
    }

    _formatElapsed(seconds) {
        const value = Math.max(0, Math.floor(seconds || 0));
        const minutes = Math.floor(value / 60);
        return String(minutes).padStart(2, '0') + ':' + String(value % 60).padStart(2, '0');
    }

    destroy() {
        this._stateUnsubscribe?.();
        this._stateUnsubscribe = null;
        this._settingsUnsubscribe?.();
        this._settingsUnsubscribe = null;
        this._chromeUnsubscribe?.();
        this._chromeUnsubscribe = null;
        if (this._grabbed) {
            try {
                global.stage.ungrab();
            } catch (error) {
                // The stage may already be gone during shutdown.
            }
            this._grabbed = false;
        }
        if (this._actor) {
            this._actor.destroy();
            this._actor = null;
        }
        this._label = null;
        this._dot = null;
        this._icon = null;
    }
}
