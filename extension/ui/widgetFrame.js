import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { applyFrameAppearance } from './appearance.js';

const HANDLE_SIZE = 18;

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

export class WidgetFrame {
    constructor({
        id, content, geometry, minSize, maxSize, host, locked = false,
        appearance = null, globalPreset = 'midnight', showResizeHandle = true,
        diagnostics, onCommit, onContextAction = null, onFirstLayout = null,
    }) {
        this._id = id;
        this._host = host;
        this._diagnostics = diagnostics;
        this._onCommit = onCommit;
        this._onFirstLayout = onFirstLayout;
        this._onContextAction = onContextAction ?? (() => {});
        this._menu = null;
        this._menuDestroyTimer = 0;
        this._minSize = { ...minSize };
        this._maxSize = { ...maxSize };
        this._locked = Boolean(locked);
        this._appearance = appearance;
        this._globalPreset = globalPreset;
        this._showResizeHandle = Boolean(showResizeHandle);
        this._destroyed = false;
        this._drag = null;
        this._capturedId = 0;
        this._stage = global.stage;
        this._layoutReady = false;

        this._actor = new St.Widget({
            style_class: 'zorin-widgets-widget',
            reactive: true,
            can_focus: true,
        });
        this._actor.set_layout_manager(new Clutter.FixedLayout());
        applyFrameAppearance(this._actor, this._appearance, this._globalPreset);
        this._content = content;
        this._actor.add_child(this._content);

        this._handle = new St.Widget({
            style_class: 'zorin-widgets-resize-handle',
            reactive: true,
            can_focus: false,
        });
        this._handle.set_size(HANDLE_SIZE, HANDLE_SIZE);
        this._actor.add_child(this._handle);
        this._syncHandleVisibility();

        this._actor.connect('button-press-event', (actor, event) => this._onPress(event, 'move'));
        this._handle.connect('button-press-event', (actor, event) => this._onPress(event, 'resize'));
        this._actor.connect('notify::size', () => this._layoutChildren());

        this._applyGeometry(geometry);
        this._layoutChildren();
    }

    get actor() {
        return this._actor;
    }

    get geometry() {
        return { ...this._geometry };
    }

    setGeometry(geometry) {
        if (this._destroyed)
            return;
        this._applyGeometry(geometry);
    }

    setLocked(locked) {
        if (this._destroyed)
            return;
        this._locked = Boolean(locked);
        this._syncHandleVisibility();
        if (this._locked)
            this._cancelDrag();
    }

    setAppearance(appearance) {
        if (this._destroyed)
            return;
        this._appearance = appearance;
        applyFrameAppearance(this._actor, this._appearance, this._globalPreset);
    }

    setGlobalPreset(preset) {
        if (this._destroyed || preset === this._globalPreset)
            return;
        this._globalPreset = preset;
        applyFrameAppearance(this._actor, this._appearance, this._globalPreset);
    }

    setShowResizeHandle(show) {
        if (this._destroyed || this._showResizeHandle === Boolean(show))
            return;
        this._showResizeHandle = Boolean(show);
        this._syncHandleVisibility();
    }

    setVisible(visible) {
        if (this._destroyed)
            return;
        this._actor.visible = Boolean(visible);
        if (!visible)
            this._cancelDrag();
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._cancelDrag();
        this._destroyMenu();
        this._stage = null;
        if (this._actor) {
            this._actor.destroy();
            this._actor = null;
        }
        this._content = null;
        this._handle = null;
    }

    _syncHandleVisibility() {
        if (this._handle)
            this._handle.visible = !this._locked && this._showResizeHandle;
    }

    _layoutChildren() {
        if (this._destroyed || !this._actor || !this._content || !this._handle)
            return;
        const width = this._actor.width;
        const height = this._actor.height;
        this._content.set_position(0, 0);
        this._content.set_size(width, height);
        this._handle.set_position(width - HANDLE_SIZE, height - HANDLE_SIZE);
        if (!this._layoutReady && width > 0 && height > 0) {
            this._layoutReady = true;
            // Initial layout may differ from requested size; persist real geometry.
            this._geometry = {
                ...this._geometry,
                width,
                height,
            };
            if (this._onFirstLayout)
                this._onFirstLayout({ ...this._geometry });
        }
    }

    _openContextMenu() {
        if (this._destroyed || !this._actor)
            return;
        this._destroyMenu();
        let menu = null;
        try {
            menu = new PopupMenu.PopupMenu(this._actor, 0.5, St.Side.TOP);
            Main.uiGroup.add_child(menu.actor);
            menu.actor.hide();
            menu.addAction('Preferences…', () => this._dispatchMenu('preferences'));
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            menu.addAction(this._locked ? 'Unlock position' : 'Lock position',
                () => this._dispatchMenu('toggle-lock'));
            menu.addAction('Hide widget', () => this._dispatchMenu('hide'));
            menu.addAction('Duplicate widget', () => this._dispatchMenu('duplicate'));
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const removeMenu = new PopupMenu.PopupSubMenuMenuItem('Remove widget');
            removeMenu.menu.addAction('Confirm remove',
                () => this._dispatchMenu('remove'));
            removeMenu.menu.addAction('Cancel', () => this._destroyMenu());
            menu.addMenuItem(removeMenu);
            this._menu = menu;
            menu.open();
        } catch (error) {
            this._diagnostics?.warn('widget',
                'could not open context menu for ' + this._id + ': ' + error.message);
            if (menu) {
                try { menu.destroy(); } catch (e) {}
            }
            this._menu = null;
        }
    }

    _dispatchMenu(action) {
        if (this._destroyed)
            return;
        this._destroyMenu();
        try {
            this._onContextAction(action);
        } catch (error) {
            this._diagnostics?.warn('widget',
                'context action failed for ' + this._id + ': ' + error.message);
        }
    }

    _destroyMenu() {
        const menu = this._menu;
        this._menu = null;
        if (!menu)
            return;
        try {
            menu.close();
        } catch (e) {
            // The menu may already be closed during Shell shutdown.
        }
        if (this._menuDestroyTimer) {
            GLib.source_remove(this._menuDestroyTimer);
            this._menuDestroyTimer = 0;
        }
        this._menuDestroyTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._menuDestroyTimer = 0;
            try {
                menu.destroy();
            } catch (e) {
                // The menu or its actor may already be gone.
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _onPress(event, mode) {
        if (this._destroyed)
            return Clutter.EVENT_PROPAGATE;
        const button = event.get_button();
        if (button === 3) {
            if (mode !== 'move')
                return Clutter.EVENT_PROPAGATE;
            this._openContextMenu();
            return Clutter.EVENT_STOP;
        }
        if (button !== 1 || this._locked || this._drag)
            return Clutter.EVENT_PROPAGATE;

        const [x, y] = event.get_coords();
        this._drag = {
            mode,
            pointerX: x,
            pointerY: y,
            start: { ...this._geometry },
        };
        this._actor?.add_style_pseudo_class?.('active');
        this._capturedId = this._stage.connect('captured-event', (actor, captured) => this._onCaptured(captured));
        return Clutter.EVENT_STOP;
    }

    _onCaptured(event) {
        if (!this._drag)
            return Clutter.EVENT_PROPAGATE;
        const type = event.type();
        if (type === Clutter.EventType.MOTION) {
            const [x, y] = event.get_coords();
            const drag = this._drag;
            const dx = Math.round(x - drag.pointerX);
            const dy = Math.round(y - drag.pointerY);
            if (drag.mode === 'move') {
                const next = {
                    ...drag.start,
                    x: drag.start.x + dx,
                    y: drag.start.y + dy,
                };
                next.monitor = this._host.getMonitorAt(
                    next.x + next.width / 2, next.y + next.height / 2);
                this._applyGeometry(next);
            } else {
                this._applyGeometry({
                    ...drag.start,
                    width: drag.start.width + dx,
                    height: drag.start.height + dy,
                });
            }
            return Clutter.EVENT_STOP;
        }
        if (type === Clutter.EventType.BUTTON_RELEASE) {
            this._finishDrag();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _finishDrag() {
        const drag = this._drag;
        this._drag = null;
        this._disconnectCapture();
        this._actor?.remove_style_pseudo_class?.('active');
        if (!drag)
            return;
        const current = this._geometry;
        if (current.x === drag.start.x && current.y === drag.start.y &&
            current.width === drag.start.width && current.height === drag.start.height &&
            current.monitor === drag.start.monitor)
            return;
        this._onCommit({ ...current });
    }

    _cancelDrag() {
        this._drag = null;
        this._disconnectCapture();
        this._actor?.remove_style_pseudo_class?.('active');
    }

    _disconnectCapture() {
        if (!this._capturedId)
            return;
        try {
            this._stage.disconnect(this._capturedId);
        } catch (e) {
            // The stage may already be shutting down.
        }
        this._capturedId = 0;
    }

    _applyGeometry(raw) {
        if (!raw || typeof raw !== 'object')
            return;
        let monitor = Number.isInteger(raw.monitor) ? raw.monitor : null;
        if (monitor === null)
            monitor = this._host.getMonitorAt(raw.x + raw.width / 2, raw.y + raw.height / 2);
        const area = this._host.getWorkArea(monitor);
        const maxWidth = Math.min(this._maxSize.width, area.width);
        const maxHeight = Math.min(this._maxSize.height, area.height);
        const width = clamp(Math.round(raw.width), this._minSize.width, maxWidth);
        const height = clamp(Math.round(raw.height), this._minSize.height, maxHeight);
        const x = clamp(Math.round(raw.x), area.x, area.x + area.width - width);
        const y = clamp(Math.round(raw.y), area.y, area.y + area.height - height);

        const previous = this._geometry;
        if (previous && previous.x === x && previous.y === y &&
            previous.width === width && previous.height === height &&
            previous.monitor === monitor)
            return;

        this._geometry = { x, y, width, height, monitor };

        const sizeChanged = !previous || previous.width !== width || previous.height !== height;
        if (sizeChanged) {
            this._actor.set_size(width, height);
            this._layoutChildren();
        }
        this._actor.set_position(x, y);
    }
}
