import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

function currentMonitor() {
    const index = global.display.get_current_monitor();
    return Main.layoutManager.monitors[index] ?? Main.layoutManager.primaryMonitor;
}

export class AreaSelector {
    constructor() {
        this._root = null;
        this._selection = null;
        this._resolve = null;
        this._start = null;
        this._dragging = false;
        this._grabbed = false;
    }

    selectArea() {
        if (this._root)
            this.cancel();
        return new Promise(resolve => {
            this._resolve = resolve;
            this._build();
        });
    }

    cancel() {
        this._finish(null);
    }

    destroy() {
        this.cancel();
    }

    _build() {
        const monitor = currentMonitor();
        if (!monitor) {
            this._finish(null);
            return;
        }
        this._monitor = monitor;

        this._root = new St.Widget({
            style_class: 'zorin-widgets-capture-area-root',
            reactive: true,
            can_focus: true,
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
        });

        this._prompt = new St.Label({
            text: 'Drag to select an area  •  Esc to cancel',
            style_class: 'zorin-widgets-capture-area-prompt',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._prompt.set_position(0, 24);
        this._prompt.set_width(monitor.width);
        this._root.add_child(this._prompt);

        this._selection = new St.Widget({
            style_class: 'zorin-widgets-capture-area-selection',
            visible: false,
            reactive: false,
        });
        this._root.add_child(this._selection);

        this._root.connect('button-press-event', (actor, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            this._start = {
                x: Math.round(x - monitor.x),
                y: Math.round(y - monitor.y),
            };
            this._dragging = true;
            this._selection.set_position(this._start.x, this._start.y);
            this._selection.set_size(1, 1);
            this._selection.show();
            return Clutter.EVENT_STOP;
        });

        this._root.connect('motion-event', (actor, event) => {
            if (!this._dragging || !this._start)
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            this._updateSelection(x - monitor.x, y - monitor.y);
            return Clutter.EVENT_STOP;
        });

        this._root.connect('button-release-event', (actor, event) => {
            if (event.get_button() !== 1 || !this._dragging || !this._start)
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            this._updateSelection(x - monitor.x, y - monitor.y);
            const area = this._selectedArea();
            this._dragging = false;
            this._start = null;
            if (!area) {
                this._selection.hide();
                this._prompt.text = 'Selection is too small  •  Drag again  •  Esc to cancel';
                return Clutter.EVENT_STOP;
            }
            this._finish(area);
            return Clutter.EVENT_STOP;
        });

        this._root.connect('key-press-event', (actor, event) => {
            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                this._finish(null);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        Main.uiGroup.add_child(this._root);
        Main.uiGroup.set_child_above_sibling(this._root, null);
        try {
            global.stage.grab(this._root);
            this._grabbed = true;
            this._root.grab_key_focus();
        } catch (error) {
            this._finish(null);
        }
    }

    _updateSelection(x, y) {
        if (!this._start)
            return;
        const left = Math.min(this._start.x, x);
        const top = Math.min(this._start.y, y);
        const width = Math.abs(x - this._start.x);
        const height = Math.abs(y - this._start.y);
        const monitor = this._monitor;
        const clampedLeft = Math.max(0, Math.min(monitor.width - 1, left));
        const clampedTop = Math.max(0, Math.min(monitor.height - 1, top));
        this._selection.set_position(clampedLeft, clampedTop);
        this._selection.set_size(Math.max(1, Math.min(monitor.width - clampedLeft, width)),
            Math.max(1, Math.min(monitor.height - clampedTop, height)));
    }

    _selectedArea() {
        if (!this._start || !this._selection)
            return null;
        const width = this._selection.width;
        const height = this._selection.height;
        if (width < 8 || height < 8)
            return null;
        return {
            x: this._monitor.x + this._selection.x,
            y: this._monitor.y + this._selection.y,
            width,
            height,
        };
    }

    _finish(area) {
        if (this._grabbed) {
            try {
                global.stage.ungrab();
            } catch (error) {
                // The stage may already have released the grab.
            }
            this._grabbed = false;
        }
        if (this._root) {
            this._root.destroy();
            this._root = null;
        }
        this._selection = null;
        this._prompt = null;
        this._start = null;
        this._dragging = false;
        const resolve = this._resolve;
        this._resolve = null;
        if (resolve)
            resolve(area);
    }
}
