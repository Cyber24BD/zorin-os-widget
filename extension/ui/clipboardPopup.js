import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    filterEntries,
    lineSummary,
    previewText,
    relativeTime,
} from '../core/clipboardModel.js';

const PASTE_DELAY_MS = 180;

function currentMonitor() {
    const index = global.display.get_current_monitor();
    return Main.layoutManager.monitors[index] ?? Main.layoutManager.primaryMonitor;
}

function terminalClass(wmClass) {
    return /(gnome-terminal|kgx|konsole|tilix|terminator|xterm|alacritty|kitty|wezterm)/
        .test(wmClass);
}

function entryIcon(text) {
    const trimmed = text.trim();
    if (/^(https?:\/\/|www\.)\S+$/i.test(trimmed))
        return 'web-browser-symbolic';
    return 'edit-paste-symbolic';
}

export class ClipboardPopup {
    constructor({ service, settings, diagnostics = null, onOpenPreferences = null }) {
        this._service = service;
        this._settings = settings;
        this._diagnostics = diagnostics;
        this._onOpenPreferences = onOpenPreferences;
        this._root = null;
        this._card = null;
        this._list = null;
        this._scrollView = null;
        this._searchEntry = null;
        this._countLabel = null;
        this._noticeLabel = null;
        this._pauseButton = null;
        this._pauseLabel = null;
        this._pauseIcon = null;
        this._clearButton = null;
        this._hintLabel = null;
        this._rowActors = [];
        this._filtered = [];
        this._selectedIndex = -1;
        this._editEntry = null;
        this._editEntryBox = null;
        this._editEntryText = null;
        this._editErrorLabel = null;
        this._serviceUnsubscribe = null;
        this._settingsUnsubscribe = null;
        this._pasteTimer = 0;
        this._pasteTime = 0;
        this._grabbed = false;
        this._destroyed = false;
        this._editEntry = null;
        this._editEntryBox = null;
        this._editEntryText = null;
        this._editErrorLabel = null;
    }

    get isOpen() {
        return Boolean(this._root);
    }

    toggle() {
        if (this.isOpen)
            this.close();
        else
            this.open();
    }

    open() {
        if (this._root || this._destroyed)
            return;
        const monitor = currentMonitor();
        if (!monitor)
            return;

        const width = Math.max(360, Math.min(560, monitor.width - 80));
        const height = Math.max(330, Math.min(520, monitor.height - 80));

        this._root = new St.Widget({
            style_class: 'zorin-widgets-clipboard-overlay',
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
        this._root.connect('key-press-event', (_actor, event) => this._onKeyPress(event));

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
            style_class: 'zorin-widgets-clipboard-card',
            reactive: true,
            x_expand: false,
            y_expand: false,
            width,
            height,
        });
        this._card.connect('button-press-event', () => Clutter.EVENT_STOP);
        center.add_child(this._card);

        const header = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'zorin-widgets-clipboard-header',
        });
        const iconBadge = new St.Bin({
            style_class: 'zorin-widgets-clipboard-icon-badge',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        iconBadge.set_child(new St.Icon({
            icon_name: 'edit-paste-symbolic',
            icon_size: 16,
            style_class: 'zorin-widgets-clipboard-icon',
        }));
        header.add_child(iconBadge);
        header.add_child(new St.Label({
            text: 'Clipboard',
            style_class: 'zorin-widgets-clipboard-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._countLabel = new St.Label({
            text: '',
            style_class: 'zorin-widgets-clipboard-count',
            y_align: Clutter.ActorAlign.CENTER,
        });
        header.add_child(this._countLabel);
        const close = new St.Button({
            style_class: 'zorin-widgets-clipboard-close icon-button',
            child: new St.Icon({ icon_name: 'window-close-symbolic', icon_size: 14 }),
            can_focus: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        close.connect('clicked', () => this.close());
        header.add_child(close);
        this._card.add_child(header);

        this._searchEntry = new St.Entry({
            style_class: 'zorin-widgets-clipboard-search',
            can_focus: true,
            x_expand: true,
            hint_text: 'Search clipboard history',
        });
        if (typeof this._searchEntry.set_primary_icon === 'function') {
            this._searchEntry.set_primary_icon(new St.Icon({
                icon_name: 'edit-find-symbolic',
                icon_size: 15,
            }));
        }
        this._searchEntry.clutter_text.connect('text-changed', () => this._refresh());
        this._searchEntry.clutter_text.connect('key-press-event',
            (_actor, event) => this._onKeyPress(event));
        this._card.add_child(this._searchEntry);

        this._noticeLabel = new St.Label({
            text: '',
            style_class: 'zorin-widgets-clipboard-notice',
            visible: false,
            x_expand: true,
        });
        this._card.add_child(this._noticeLabel);

        this._editEntryBox = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            visible: false,
            style_class: 'zorin-widgets-clipboard-edit-box',
        });
        const editLabel = new St.Label({
            text: 'Edit entry',
            style_class: 'zorin-widgets-clipboard-edit-label',
        });
        this._editEntryBox.add_child(editLabel);
        this._editEntry = new St.Entry({
            style_class: 'zorin-widgets-clipboard-edit-entry',
            can_focus: true,
            x_expand: true,
        });
        this._editEntry.clutter_text.single_line_mode = false;
        this._editEntry.clutter_text.line_wrap = true;
        this._editEntry.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._editEntry.clutter_text.connect('key-press-event',
            (_actor, event) => this._onEditKeyPress(event));
        this._editEntryBox.add_child(this._editEntry);
        this._editErrorLabel = new St.Label({
            text: '',
            style_class: 'zorin-widgets-clipboard-edit-error',
            visible: false,
        });
        this._editEntryBox.add_child(this._editErrorLabel);
        const editActions = new St.BoxLayout({
            x_expand: true,
            style_class: 'zorin-widgets-clipboard-edit-actions',
        });
        const saveEdit = new St.Button({
            label: 'Save',
            style_class: 'zorin-widgets-clipboard-footer-button',
            can_focus: false,
        });
        saveEdit.connect('clicked', () => this._saveEdit());
        const cancelEdit = new St.Button({
            label: 'Cancel',
            style_class: 'zorin-widgets-clipboard-footer-button',
            can_focus: false,
        });
        cancelEdit.connect('clicked', () => this._cancelEdit());
        editActions.add_child(saveEdit);
        editActions.add_child(cancelEdit);
        this._editEntryBox.add_child(editActions);
        this._card.add_child(this._editEntryBox);

        this._list = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style_class: 'zorin-widgets-clipboard-list',
        });
        this._scrollView = new St.ScrollView({
            style_class: 'zorin-widgets-clipboard-scroll',
            x_expand: true,
            y_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
        });
        this._scrollView.add_child(this._list);
        this._card.add_child(this._scrollView);

        const footer = new St.BoxLayout({
            x_expand: true,
            style_class: 'zorin-widgets-clipboard-footer',
        });
        const pause = this._footerButton('media-playback-pause-symbolic', 'Pause', () => {
            this._settings.set('clipboardPaused', !this._settings.clipboardPaused);
        });
        this._pauseButton = pause.button;
        this._pauseLabel = pause.label;
        this._pauseIcon = pause.icon;
        footer.add_child(this._pauseButton);

        const clear = this._footerButton('edit-clear-all-symbolic', 'Clear', () => {
            this._service.clear();
        });
        this._clearButton = clear.button;
        footer.add_child(this._clearButton);

        const settings = this._footerButton('emblem-system-symbolic', 'Settings', () => {
            this.close();
            this._onOpenPreferences?.();
        });
        footer.add_child(settings.button);
        this._card.add_child(footer);

        this._hintLabel = new St.Label({
            text: '',
            style_class: 'zorin-widgets-clipboard-hint',
        });
        this._card.add_child(this._hintLabel);

        Main.uiGroup.add_child(this._root);
        Main.uiGroup.set_child_above_sibling(this._root, null);
        try {
            global.stage.grab(this._root);
            this._grabbed = true;
            this._searchEntry.grab_key_focus();
        } catch (error) {
            this.close();
            return;
        }

        this._serviceUnsubscribe = this._service.connect(() => this._refresh());
        this._settingsUnsubscribe = this._settings.connect(key => {
            if (key === 'clipboard-paste-on-select' || key === 'clipboard-paused')
                this._refresh();
        });
        this._refresh();
    }

    close() {
        if (!this._root)
            return;
        this._serviceUnsubscribe?.();
        this._serviceUnsubscribe = null;
        this._settingsUnsubscribe?.();
        this._settingsUnsubscribe = null;
        if (this._pasteTimer) {
            GLib.source_remove(this._pasteTimer);
            this._pasteTimer = 0;
        }

        if (this._grabbed) {
            try {
                global.stage.ungrab();
            } catch (_error) {
                // The stage may already have released the grab.
            }
            this._grabbed = false;
        }

        this._root.destroy();
        this._root = null;
        this._card = null;
        this._list = null;
        this._scrollView = null;
        this._searchEntry = null;
        this._countLabel = null;
        this._noticeLabel = null;
        this._pauseButton = null;
        this._pauseLabel = null;
        this._pauseIcon = null;
        this._clearButton = null;
        this._hintLabel = null;
        this._rowActors = [];
        this._filtered = [];
        this._selectedIndex = -1;
        this._editEntry = null;
        this._editEntryBox = null;
        this._editEntryText = null;
        this._editErrorLabel = null;
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this.close();
    }

    _footerButton(iconName, label, onClick) {
        const button = new St.Button({
            style_class: 'zorin-widgets-clipboard-footer-button',
            can_focus: false,
        });
        const content = new St.BoxLayout({
            style_class: 'zorin-widgets-clipboard-footer-content',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const icon = new St.Icon({
            icon_name: iconName,
            icon_size: 13,
            style_class: 'zorin-widgets-clipboard-footer-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const labelActor = new St.Label({
            text: label,
            style_class: 'zorin-widgets-clipboard-footer-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        content.add_child(icon);
        content.add_child(labelActor);
        button.set_child(content);
        button.connect('clicked', onClick);
        return { button, icon, label: labelActor };
    }

    _onKeyPress(event) {
        if (this._editEntryBox?.visible)
            return Clutter.EVENT_PROPAGATE;
        const symbol = event.get_key_symbol();
        if (symbol === Clutter.KEY_Escape) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Up) {
            this._moveSelection(-1);
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Down) {
            this._moveSelection(1);
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
            this._activateSelection();
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Delete) {
            const entry = this._filtered[this._selectedIndex];
            if (entry)
                this._service.remove(entry.text);
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_e &&
            (event.get_state() & Clutter.ModifierType.CONTROL_MASK)) {
            this._beginEdit();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _onEditKeyPress(event) {
        const symbol = event.get_key_symbol();
        if (symbol === Clutter.KEY_Escape) {
            this._cancelEdit();
            return Clutter.EVENT_STOP;
        }
        if ((symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) &&
            (event.get_state() & Clutter.ModifierType.CONTROL_MASK)) {
            this._saveEdit();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _beginEdit() {
        const entry = this._filtered[this._selectedIndex];
        if (!entry || !this._editEntryBox)
            return;
        this._editEntryText = entry.text;
        this._editEntry.text = entry.text;
        this._editErrorLabel.text = '';
        this._editErrorLabel.visible = false;
        this._editEntryBox.visible = true;
        this._searchEntry.reactive = false;
        this._searchEntry.opacity = 120;
        this._editEntry.grab_key_focus();
    }

    _cancelEdit() {
        this._editEntryText = null;
        if (this._editEntryBox)
            this._editEntryBox.visible = false;
        if (this._searchEntry) {
            this._searchEntry.reactive = true;
            this._searchEntry.opacity = 255;
            this._searchEntry.grab_key_focus();
        }
    }

    _saveEdit() {
        const oldText = this._editEntryText;
        const newText = this._editEntry?.text ?? '';
        if (!oldText)
            return;
        if (newText.trim().length === 0) {
            this._editErrorLabel.text = 'Entry cannot be empty';
            this._editErrorLabel.visible = true;
            return;
        }
        const ok = this._service.update(oldText, newText);
        if (!ok) {
            this._editErrorLabel.text = 'Could not update entry';
            this._editErrorLabel.visible = true;
            return;
        }
        this._cancelEdit();
    }

    _moveSelection(delta) {
        if (this._filtered.length === 0)
            return;
        const length = this._filtered.length;
        this._selectedIndex = (this._selectedIndex + delta + length) % length;
        this._syncSelection();
    }

    _activateSelection() {
        const entry = this._filtered[this._selectedIndex];
        if (entry)
            this._choose(entry);
    }

    _choose(entry) {
        if (!entry)
            return;
        const text = entry.text;
        this._pasteTime = (Clutter.get_current_event_time() || 0) * 1000;
        this.close();
        if (!this._service.useEntry(text))
            return;
        if (!this._settings.clipboardPasteOnSelect)
            return;

        this._pasteTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PASTE_DELAY_MS, () => {
            this._pasteTimer = 0;
            this._autoPaste();
            return GLib.SOURCE_REMOVE;
        });
    }

    _autoPaste() {
        if (this._destroyed)
            return;
        const window = global.display.focus_window;
        if (!window) {
            this._diagnostics?.warn('clipboard',
                'clipboard entry copied, but no window was focused to paste into');
            return;
        }

        const wmClass = (window.get_wm_class?.() ?? '').toLocaleLowerCase();
        const useShift = terminalClass(wmClass);
        const time = this._pasteTime || GLib.get_monotonic_time();
        // Use evdev keycodes so the shortcut follows the physical key position
        // and still works when the user has a non-Latin keyboard layout.
        const KEY_LEFTCTRL = 29;
        const KEY_LEFTSHIFT = 42;
        const KEY_V = 47;
        try {
            const seat = Clutter.get_default_backend().get_default_seat();
            const device = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            device.notify_key(time, KEY_LEFTCTRL, Clutter.KeyState.PRESSED);
            if (useShift)
                device.notify_key(time, KEY_LEFTSHIFT, Clutter.KeyState.PRESSED);
            device.notify_key(time, KEY_V, Clutter.KeyState.PRESSED);
            device.notify_key(time, KEY_V, Clutter.KeyState.RELEASED);
            if (useShift)
                device.notify_key(time, KEY_LEFTSHIFT, Clutter.KeyState.RELEASED);
            device.notify_key(time, KEY_LEFTCTRL, Clutter.KeyState.RELEASED);
        } catch (error) {
            this._diagnostics?.warn('clipboard',
                'could not paste automatically: ' + error.message);
        }
    }

    _refresh() {
        if (!this._root || !this._list || !this._searchEntry)
            return;

        const selectedText = this._filtered[this._selectedIndex]?.text;
        const entries = this._service.entries;
        this._filtered = filterEntries(entries, this._searchEntry.text);
        this._list.destroy_all_children();
        this._rowActors = [];

        if (this._filtered.length === 0) {
            const empty = new St.Label({
                text: entries.length === 0 ? 'Nothing copied yet' : 'No matches',
                style_class: 'zorin-widgets-clipboard-empty',
                x_expand: true,
            });
            this._list.add_child(empty);
            this._selectedIndex = -1;
        } else {
            for (const entry of this._filtered) {
                const row = this._createRow(entry);
                this._list.add_child(row);
                this._rowActors.push(row);
            }
            const oldIndex = selectedText
                ? this._filtered.findIndex(entry => entry.text === selectedText)
                : -1;
            this._selectedIndex = oldIndex >= 0 ? oldIndex : 0;
            this._syncSelection();
        }

        this._countLabel.text = this._searchEntry.text.trim().length > 0
            ? this._filtered.length + ' of ' + entries.length
            : entries.length + (entries.length === 1 ? ' item' : ' items');
        this._noticeLabel.text = 'History is paused';
        this._noticeLabel.visible = this._settings.clipboardPaused;
        if (this._pauseLabel) {
            this._pauseLabel.text = this._settings.clipboardPaused ? 'Resume' : 'Pause';
            this._pauseIcon.icon_name = this._settings.clipboardPaused
                ? 'media-playback-start-symbolic'
                : 'media-playback-pause-symbolic';
        }
        this._clearButton.reactive = entries.length > 0;
        this._clearButton.opacity = entries.length > 0 ? 255 : 120;
        this._hintLabel.text = this._settings.clipboardPasteOnSelect
            ? 'Enter pastes · Del removes · Ctrl+E edits · Esc closes'
            : 'Enter copies · Del removes · Ctrl+E edits · Esc closes';
        this._scrollToSelection();
    }

    _createRow(entry) {
        const row = new St.Button({
            style_class: 'zorin-widgets-clipboard-row',
            can_focus: false,
            x_expand: true,
        });
        const content = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'zorin-widgets-clipboard-row-content',
        });
        content.add_child(new St.Icon({
            icon_name: entryIcon(entry.text),
            icon_size: 16,
            style_class: 'zorin-widgets-clipboard-row-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        const textBox = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style_class: 'zorin-widgets-clipboard-row-text',
        });
        const preview = new St.Label({
            text: previewText(entry.text),
            style_class: 'zorin-widgets-clipboard-row-preview',
            x_expand: true,
        });
        preview.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        preview.clutter_text.line_wrap = false;
        preview.clutter_text.single_line_mode = true;
        textBox.add_child(preview);

        const meta = lineSummary(entry.text) + ' · ' + relativeTime(entry.copiedAt);
        textBox.add_child(new St.Label({
            text: meta,
            style_class: 'zorin-widgets-clipboard-row-meta',
            x_expand: true,
        }));
        content.add_child(textBox);

        const actions = new St.BoxLayout({
            style_class: 'zorin-widgets-clipboard-row-actions',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const editBtn = new St.Button({
            style_class: 'zorin-widgets-clipboard-row-action icon-button',
            child: new St.Icon({ icon_name: 'document-edit-symbolic', icon_size: 13 }),
            can_focus: false,
        });
        editBtn.connect('clicked', () => {
            const idx = this._filtered.findIndex(e => e.text === entry.text);
            if (idx >= 0)
                this._selectedIndex = idx;
            this._syncSelection();
            this._beginEdit();
            return Clutter.EVENT_STOP;
        });
        const delBtn = new St.Button({
            style_class: 'zorin-widgets-clipboard-row-action icon-button',
            child: new St.Icon({ icon_name: 'user-trash-symbolic', icon_size: 13 }),
            can_focus: false,
        });
        delBtn.connect('clicked', () => {
            this._service.remove(entry.text);
            return Clutter.EVENT_STOP;
        });
        actions.add_child(editBtn);
        actions.add_child(delBtn);
        content.add_child(actions);

        row.set_child(content);
        row.connect('clicked', () => this._choose(entry));
        return row;
    }

    _syncSelection() {
        for (let index = 0; index < this._rowActors.length; index++) {
            const row = this._rowActors[index];
            row.style_class = index === this._selectedIndex
                ? 'zorin-widgets-clipboard-row zorin-widgets-clipboard-row-selected'
                : 'zorin-widgets-clipboard-row';
        }
        this._scrollToSelection();
    }

    _scrollToSelection() {
        if (!this._scrollView || this._selectedIndex < 0)
            return;
        const row = this._rowActors[this._selectedIndex];
        if (!row)
            return;
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (!this._scrollView || !row.get_parent())
                return GLib.SOURCE_REMOVE;
            const adjustment = this._scrollView.vscroll.adjustment;
            if (!adjustment)
                return GLib.SOURCE_REMOVE;
            const top = row.y;
            const bottom = top + row.height;
            if (top < adjustment.value)
                adjustment.value = top;
            else if (bottom > adjustment.value + adjustment.page_size)
                adjustment.value = bottom - adjustment.page_size;
            return GLib.SOURCE_REMOVE;
        });
    }
}