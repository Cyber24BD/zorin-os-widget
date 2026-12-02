import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const LOG_PREFIX = '[zorin-widgets/stage0]';
const STATE_VERSION = 1;
const WIDGET_WIDTH = 232;
const WIDGET_HEIGHT = 96;
const MIN_WIDGET_WIDTH = 180;
const MIN_WIDGET_HEIGHT = 84;
const MAX_WIDGET_WIDTH = 520;
const MAX_WIDGET_HEIGHT = 360;
const RESIZE_HANDLE_SIZE = 18;

function log(message) {
    console.log(LOG_PREFIX + ' ' + message);
}

function describeActor(actor) {
    if (!actor)
        return 'null';

    let type = 'actor';
    try {
        if (actor.constructor && actor.constructor.$gtype)
            type = actor.constructor.$gtype.name;
        else if (actor.constructor && actor.constructor.name)
            type = actor.constructor.name;
    } catch (e) {
    }

    try {
        const window = actor.meta_window;
        if (window) {
            return type + ' [title="' + (window.get_title() || '') +
                '", class="' + (window.get_wm_class() || '') + '"]';
        }
    } catch (e) {
    }

    return type;
}

function statePath() {
    return GLib.build_filenamev([
        GLib.get_user_data_dir(),
        'zorin-desktop-widgets',
        'stage0-state.json',
    ]);
}

export class Stage0Widget {
    constructor() {
        this._actor = null;
        this._clockLabel = null;
        this._dateLabel = null;
        this._windowGroup = null;
        this._backgroundGroup = null;
        this._host = null;

        this._destroyed = false;
        this._position = null;
        this._size = { width: WIDGET_WIDTH, height: WIDGET_HEIGHT };
        this._resizeHandle = null;
        this._contentBox = null;

        this._clockId = 0;
        this._saveSource = 0;
        this._restackSource = 0;
        this._diagnosticSources = [];
        this._drag = null;
        this._dragCaptureId = 0;
        this._capturedHandler = null;

        this._restackedId = 0;
        this._windowCreatedId = 0;
        this._monitorsChangedId = 0;

        this._cancellable = new Gio.Cancellable();
    }

    enable() {
        try {
            this._buildActor();
            this._selectHost();
            this._connectSignals();
            this._restoreState();
            this._tickClock();
            this._clockId = GLib.timeout_add_seconds(
                GLib.PRIORITY_DEFAULT, 1, () => {
                    if (this._destroyed)
                        return GLib.SOURCE_REMOVE;
                    this._tickClock();
                    return GLib.SOURCE_CONTINUE;
                }
            );
            this._scheduleDiagnostics(2500);
            this._scheduleDiagnostics(7000);
            log('enabled; host=' + this._host);
        } catch (e) {
            log('enable failed: ' + e.message + '\n' + e.stack);
            this.destroy();
        }
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;

        try {
            this._cancellable.cancel();
        } catch (e) {
        }

        this._cancelDrag();

        for (const id of this._diagnosticSources) {
            try {
                GLib.source_remove(id);
            } catch (e) {
            }
        }
        this._diagnosticSources = [];

        if (this._clockId) {
            try { GLib.source_remove(this._clockId); } catch (e) {}
            this._clockId = 0;
        }
        if (this._saveSource) {
            try { GLib.source_remove(this._saveSource); } catch (e) {}
            this._saveSource = 0;
        }
        if (this._restackSource) {
            try { GLib.source_remove(this._restackSource); } catch (e) {}
            this._restackSource = 0;
        }

        this._disconnectSignals();

        if (this._actor) {
            this._actor.destroy();
            this._actor = null;
        }
        this._clockLabel = null;
        this._dateLabel = null;
        this._resizeHandle = null;
        this._contentBox = null;
        this._windowGroup = null;
        this._backgroundGroup = null;

        log('destroyed; host actors/timers released');
    }

    _buildActor() {
        this._clockLabel = new St.Label({
            style_class: 'zorin-widgets-stage0-clock',
            text: '--:--:--',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._dateLabel = new St.Label({
            style_class: 'zorin-widgets-stage0-date',
            text: 'Stage 0',
            x_align: Clutter.ActorAlign.CENTER,
        });

        const box = new St.BoxLayout({
            vertical: true,
            style_class: 'zorin-widgets-stage0-box',
        });
        box.add_child(this._clockLabel);
        box.add_child(this._dateLabel);

        this._actor = new St.Widget({
            style_class: 'zorin-widgets-stage0-widget',
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_expand: false,
            y_expand: false,
        });
        this._actor.set_layout_manager(new Clutter.FixedLayout());
        this._contentBox = box;
        this._actor.add_child(box);

        this._resizeHandle = new St.Widget({
            style_class: 'zorin-widgets-stage0-resize-handle',
            reactive: true,
            track_hover: true,
        });
        this._resizeHandle.set_size(RESIZE_HANDLE_SIZE,
            RESIZE_HANDLE_SIZE);
        this._resizeHandle.connect('button-press-event', (actor, event) =>
            this._onResizePress(event));
        this._actor.add_child(this._resizeHandle);

        this._actor.set_size(WIDGET_WIDTH, WIDGET_HEIGHT);
        this._actor.connect('notify::size', () => this._layoutChildren());
        this._layoutChildren();
        this._actor.connect('button-press-event', (actor, event) =>
            this._onButtonPress(event));
    }

    _layoutChildren() {
        if (!this._actor)
            return;
        const width = this._actor.get_width();
        const height = this._actor.get_height();
        if (this._contentBox) {
            this._contentBox.set_position(0, 0);
            this._contentBox.set_size(width, height);
        }
        if (this._resizeHandle) {
            this._resizeHandle.set_position(
                Math.max(0, width - RESIZE_HANDLE_SIZE),
                Math.max(0, height - RESIZE_HANDLE_SIZE));
        }
    }

    _selectHost() {
        this._windowGroup = global.window_group ?? null;
        try {
            this._backgroundGroup = Main.layoutManager._backgroundGroup ?? null;
        } catch (e) {
            this._backgroundGroup = null;
        }

        if (this._windowGroup) {
            try {
                this._windowGroup.add_child(this._actor);
                this._host = 'window-group';
                log('actor added to global.window_group; children=' +
                    this._windowGroup.get_children().length);
                this._restackAboveDesktop(true);
                return;
            } catch (e) {
                log('window-group host failed: ' + e.message);
                try {
                    if (this._actor.get_parent())
                        this._actor.get_parent().remove_child(this._actor);
                } catch (removeError) {
                }
            }
        }

        if (this._backgroundGroup) {
            this._backgroundGroup.add_child(this._actor);
            this._host = 'background-group';
            log('actor added to layout background group (fallback)');
            return;
        }

        throw new Error('No usable host actor group found');
    }

    _connectSignals() {
        this._restackedId = global.display.connect('restacked', () =>
            this._scheduleRestack());
        this._windowCreatedId = global.display.connect('window-created',
            (display, window) => {
                this._scheduleRestack();
                if (window && (window.get_title() || '').startsWith('@!'))
                    this._scheduleDiagnostics(1200);
            });
        this._monitorsChangedId = Main.layoutManager.connect('monitors-changed',
            () => this._onMonitorsChanged());
    }

    _disconnectSignals() {
        try { if (this._restackedId) global.display.disconnect(this._restackedId); } catch (e) {}
        try { if (this._windowCreatedId) global.display.disconnect(this._windowCreatedId); } catch (e) {}
        try { if (this._monitorsChangedId) Main.layoutManager.disconnect(this._monitorsChangedId); } catch (e) {}
        this._restackedId = 0;
        this._windowCreatedId = 0;
        this._monitorsChangedId = 0;
    }

    _restoreState() {
        this._applySize(WIDGET_WIDTH, WIDGET_HEIGHT);
        this._applyPosition(this._defaultPosition());

        const file = Gio.File.new_for_path(statePath());
        file.load_contents_async(this._cancellable, (source, result) => {
            if (this._destroyed)
                return;
            try {
                const contents = source.load_contents_finish(result);
                const bytes = contents[1];
                const state = JSON.parse(new TextDecoder().decode(bytes));
                if (state && state.version === STATE_VERSION && state.position) {
                    const size = state.size || {};
                    this._applySize(size.width, size.height);
                    this._applyPosition(state.position);
                    log('restored state from ' + statePath());
                } else {
                    log('state file ignored: unsupported format');
                }
            } catch (e) {
                log('no restorable state: ' + e.message);
            }
        });
    }

    _defaultPosition() {
        let index = Main.layoutManager.primaryIndex;
        if (index < 0 || index >= Main.layoutManager.monitors.length)
            index = 0;
        const area = this._getWorkArea(index);
        return {
            x: area.x + area.width - WIDGET_WIDTH - 32,
            y: area.y + 32,
            monitor: index,
        };
    }

    _getWorkArea(index) {
        const monitors = Main.layoutManager.monitors;
        if (!monitors || monitors.length === 0)
            return { x: 0, y: 0, width: WIDGET_WIDTH, height: WIDGET_HEIGHT };
        if (index < 0 || index >= monitors.length) {
            index = Main.layoutManager.primaryIndex;
            if (index < 0 || index >= monitors.length)
                index = 0;
        }
        try {
            return Main.layoutManager.getWorkAreaForMonitor(index);
        } catch (e) {
            return monitors[index];
        }
    }

    _monitorAt(x, y) {
        const monitors = Main.layoutManager.monitors || [];
        for (let i = 0; i < monitors.length; i++) {
            const monitor = monitors[i];
            if (x >= monitor.x && x < monitor.x + monitor.width &&
                y >= monitor.y && y < monitor.y + monitor.height)
                return i;
        }
        if (monitors.length === 0)
            return 0;
        const primary = Main.layoutManager.primaryIndex;
        return primary >= 0 && primary < monitors.length ? primary : 0;
    }

    _applySize(width, height) {
        if (!this._actor || this._destroyed)
            return;

        let monitor = this._position &&
            Number.isInteger(this._position.monitor) ?
            this._position.monitor : Main.layoutManager.primaryIndex;
        const monitors = Main.layoutManager.monitors || [];
        if (monitor < 0 || monitor >= monitors.length)
            monitor = monitors.length > 0 ? 0 : -1;
        const area = this._getWorkArea(monitor);
        const maxWidth = Math.max(MIN_WIDGET_WIDTH,
            Math.min(MAX_WIDGET_WIDTH, area.width));
        const maxHeight = Math.max(MIN_WIDGET_HEIGHT,
            Math.min(MAX_WIDGET_HEIGHT, area.height));
        const requestedWidth = Number.isFinite(width) ? width : WIDGET_WIDTH;
        const requestedHeight = Number.isFinite(height) ? height : WIDGET_HEIGHT;
        const newWidth = Math.round(Math.min(Math.max(requestedWidth,
            MIN_WIDGET_WIDTH), maxWidth));
        const newHeight = Math.round(Math.min(Math.max(requestedHeight,
            MIN_WIDGET_HEIGHT), maxHeight));

        this._actor.set_size(newWidth, newHeight);
        this._size = { width: newWidth, height: newHeight };
    }

    _applyPosition(position) {
        if (!this._actor || this._destroyed)
            return;
        const monitors = Main.layoutManager.monitors || [];
        let monitor = Number.isInteger(position.monitor) ?
            position.monitor : this._monitorAt(position.x, position.y);
        if (monitor < 0 || monitor >= monitors.length) {
            monitor = Main.layoutManager.primaryIndex;
            if (monitor < 0 || monitor >= monitors.length)
                monitor = 0;
        }

        const area = this._getWorkArea(monitor);
        const width = this._actor.get_width() || WIDGET_WIDTH;
        const height = this._actor.get_height() || WIDGET_HEIGHT;
        const maxX = area.x + Math.max(0, area.width - width);
        const maxY = area.y + Math.max(0, area.height - height);
        let x = Number.isFinite(position.x) ? position.x : area.x;
        let y = Number.isFinite(position.y) ? position.y : area.y;
        x = Math.min(Math.max(x, area.x), maxX);
        y = Math.min(Math.max(y, area.y), maxY);

        this._moveTo(x, y, monitor);
    }

    _moveTo(x, y, monitorIndex) {
        if (!this._actor)
            return;
        const width = this._actor.get_width() || WIDGET_WIDTH;
        const height = this._actor.get_height() || WIDGET_HEIGHT;
        let monitor = Number.isInteger(monitorIndex) ? monitorIndex :
            this._monitorAt(x + width / 2, y + height / 2);
        const area = this._getWorkArea(monitor);
        const maxX = area.x + Math.max(0, area.width - width);
        const maxY = area.y + Math.max(0, area.height - height);
        const clampedX = Math.round(Math.min(Math.max(x, area.x), maxX));
        const clampedY = Math.round(Math.min(Math.max(y, area.y), maxY));
        this._actor.set_position(clampedX, clampedY);
        this._position = { x: clampedX, y: clampedY, monitor };
    }

    _onButtonPress(event) {
        let button;
        try {
            button = event.get_button();
        } catch (e) {
            return Clutter.EVENT_PROPAGATE;
        }
        if (button !== 1)
            return Clutter.EVENT_PROPAGATE;
        if (this._drag)
            return Clutter.EVENT_STOP;

        return this._beginPointerGrab('move', event);
    }

    _onResizePress(event) {
        let button;
        try {
            button = event.get_button();
        } catch (e) {
            return Clutter.EVENT_PROPAGATE;
        }
        if (button !== 1)
            return Clutter.EVENT_PROPAGATE;
        if (this._drag)
            return Clutter.EVENT_STOP;

        return this._beginPointerGrab('resize', event);
    }

    _beginPointerGrab(mode, event) {
        const coords = event.get_coords();
        const actorPos = this._actor.get_transformed_position();
        this._drag = {
            mode,
            pointerX: coords[0],
            pointerY: coords[1],
            actorX: actorPos[0],
            actorY: actorPos[1],
            width: this._actor.get_width(),
            height: this._actor.get_height(),
        };
        this._capturedHandler = (stage, capturedEvent) =>
            this._onCapturedEvent(capturedEvent);
        this._dragCaptureId = global.stage.connect('captured-event',
            this._capturedHandler);
        return Clutter.EVENT_STOP;
    }

    _onCapturedEvent(event) {
        if (!this._drag || this._destroyed)
            return Clutter.EVENT_PROPAGATE;

        const type = event.type();
        if (type === Clutter.EventType.MOTION) {
            const coords = event.get_coords();
            const dx = coords[0] - this._drag.pointerX;
            const dy = coords[1] - this._drag.pointerY;
            if (this._drag.mode === 'resize') {
                this._applySize(this._drag.width + dx,
                    this._drag.height + dy);
                if (this._position) {
                    this._moveTo(this._position.x, this._position.y,
                        this._position.monitor);
                }
            } else {
                this._moveTo(this._drag.actorX + dx, this._drag.actorY + dy);
            }
            return Clutter.EVENT_STOP;
        }
        if (type === Clutter.EventType.BUTTON_RELEASE) {
            this._endDrag();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _endDrag() {
        const mode = this._drag ? this._drag.mode : 'move';
        this._cancelDrag();
        if (!this._position)
            return;
        log('drag ended mode=' + mode +
            ' at x=' + this._position.x + ' y=' + this._position.y +
            ' size=' + (this._size ? this._size.width + 'x' +
            this._size.height : 'unknown') +
            ' monitor=' + this._position.monitor);
        this._scheduleSave();
    }

    _cancelDrag() {
        if (this._dragCaptureId) {
            try { global.stage.disconnect(this._dragCaptureId); } catch (e) {}
            this._dragCaptureId = 0;
        }
        this._capturedHandler = null;
        this._drag = null;
    }

    _scheduleSave() {
        if (this._destroyed)
            return;
        if (this._saveSource) {
            try { GLib.source_remove(this._saveSource); } catch (e) {}
            this._saveSource = 0;
        }
        this._saveSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._saveSource = 0;
            this._saveState();
            return GLib.SOURCE_REMOVE;
        });
    }

    _saveState() {
        if (this._destroyed || !this._position)
            return;

        const path = statePath();
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
        } catch (e) {
            log('could not create state directory: ' + e.message);
            return;
        }

        const state = {
            version: STATE_VERSION,
            position: this._position,
            size: this._size ? {
                width: this._size.width,
                height: this._size.height,
            } : null,
        };
        const bytes = new TextEncoder().encode(JSON.stringify(state, null, 2));
        const file = Gio.File.new_for_path(path);
        file.replace_contents_async(
            bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION,
            this._cancellable,
            (source, result) => {
                if (this._destroyed)
                    return;
                try {
                    source.replace_contents_finish(result);
                    try {
                        source.set_attribute_uint32('unix::mode', 0o600,
                            Gio.FileQueryInfoFlags.NONE, null);
                    } catch (modeError) {
                    }
                    log('state saved to ' + path);
                } catch (e) {
                    log('state save failed: ' + e.message);
                }
            }
        );
    }

    _tickClock() {
        if (!this._clockLabel || !this._dateLabel)
            return;
        try {
            const now = GLib.DateTime.new_now_local();
            this._clockLabel.set_text(now.format('%H:%M:%S') || '--:--:--');
            this._dateLabel.set_text(now.format('%a, %d %b') || '');
        } catch (e) {
            log('clock update failed: ' + e.message);
        }
    }

    _onMonitorsChanged() {
        if (this._destroyed || !this._position)
            return;
        this._applySize(this._size ? this._size.width : WIDGET_WIDTH,
            this._size ? this._size.height : WIDGET_HEIGHT);
        this._applyPosition(this._position);
    }

    _scheduleDiagnostics(delayMs) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._diagnosticSources = this._diagnosticSources.filter(
                sourceId => sourceId !== id);
            if (!this._destroyed)
                this._logDiagnostics();
            return GLib.SOURCE_REMOVE;
        });
        this._diagnosticSources.push(id);
    }

    _logDiagnostics() {
        if (!this._actor || this._destroyed)
            return;
        try {
            const pos = this._actor.get_transformed_position();
            const width = this._actor.get_width();
            const height = this._actor.get_height();
            const centerX = Math.round(pos[0] + width / 2);
            const centerY = Math.round(pos[1] + height / 2);
            const outsideX = Math.round(Math.max(0, pos[0] - 24));
            const outsideY = Math.round(pos[1] + 8);

            const pickedAll = global.stage.get_actor_at_pos(
                Clutter.PickMode.ALL, centerX, centerY);
            const pickedReactive = global.stage.get_actor_at_pos(
                Clutter.PickMode.REACTIVE, centerX, centerY);
            const outsideAll = global.stage.get_actor_at_pos(
                Clutter.PickMode.ALL, outsideX, outsideY);
            const handleX = Math.round(pos[0] + width - 9);
            const handleY = Math.round(pos[1] + height - 9);
            const handlePicked = global.stage.get_actor_at_pos(
                Clutter.PickMode.REACTIVE, handleX, handleY);
            log('diagnostics: host=' + this._host +
                ' pos=' + Math.round(pos[0]) + ',' + Math.round(pos[1]) +
                ' size=' + width + 'x' + height +
                ' parent=' + describeActor(this._actor.get_parent()));
            log('diagnostics: hit center ALL=' + describeActor(pickedAll) +
                ' isWidget=' + this._isSelfOrChild(pickedAll));
            log('diagnostics: hit center REACTIVE=' + describeActor(pickedReactive) +
                ' isWidget=' + this._isSelfOrChild(pickedReactive));
            log('diagnostics: hit outside ALL=' + describeActor(outsideAll) +
                ' isWidget=' + this._isSelfOrChild(outsideAll));
            log('diagnostics: hit resize handle=' +
                (handlePicked === this._resizeHandle) +
                ' actor=' + describeActor(handlePicked));
            log('diagnostics: window actors=' + global.get_window_actors().length);
            for (const actor of global.get_window_actors()) {
                log('diagnostics: window ' + describeActor(actor) +
                    ' parent=' + describeActor(actor.get_parent()));
            }
        } catch (e) {
            log('diagnostics failed: ' + e.message);
        }
    }

    _isSelfOrChild(actor) {
        let current = actor;
        while (current) {
            if (current === this._actor)
                return true;
            current = current.get_parent();
        }
        return false;
    }

    _restackAboveDesktop(logAlways) {
        if (this._destroyed || this._host !== 'window-group' || !this._actor)
            return;

        try {
            const children = this._windowGroup.get_children();
            const actorIndex = children.indexOf(this._actor);
            if (actorIndex < 0)
                return;

            let reference = null;
            let referenceIndex = -1;
            for (const actor of global.get_window_actors()) {
                if (!this._isDesktopIconsActor(actor))
                    continue;
                const index = children.indexOf(actor);
                if (index < 0)
                    continue;
                if (index > referenceIndex) {
                    reference = actor;
                    referenceIndex = index;
                }
            }

            if (!reference) {
                const windowActors = global.get_window_actors();
                if (windowActors.length > 0) {
                    const firstIndex = children.indexOf(windowActors[0]);
                    if (firstIndex >= 0 && actorIndex > firstIndex) {
                        this._windowGroup.set_child_below_sibling(
                            this._actor, windowActors[0]);
                    }
                }
                if (logAlways)
                    log('no desktop-icons window yet; widget kept below windows');
                return;
            }

            if (actorIndex !== referenceIndex + 1) {
                this._windowGroup.set_child_above_sibling(this._actor, reference);
                log('stacking: widget placed above desktop-icons window [' +
                    describeActor(reference) + ']');
            } else if (logAlways) {
                log('stacking: widget already above desktop-icons window [' +
                    describeActor(reference) + ']');
            }
        } catch (e) {
            log('stacking repair failed: ' + e.message);
        }
    }

    _isDesktopIconsActor(actor) {
        try {
            const window = actor.meta_window;
            if (!window)
                return false;
            if (window.get_window_type() === Meta.WindowType.DESKTOP)
                return true;
            return (window.get_title() || '').startsWith('@!');
        } catch (e) {
            return false;
        }
    }

    _scheduleRestack() {
        if (this._destroyed || this._restackSource)
            return;
        this._restackSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._restackSource = 0;
            if (!this._destroyed)
                this._restackAboveDesktop(false);
            return GLib.SOURCE_REMOVE;
        });
    }
}
