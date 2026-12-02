import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import { INSTANCE_PRESETS, normalizeAppearanceRecord } from './core/appearance.js';
import { listAudioSources } from './providers/audioSources.js';
import { defaultRecordingFolder, defaultScreenshotFolder } from './providers/captureUtils.js';

const PRESET_LABELS = ['Midnight', 'Light', 'Accent', 'Transparent'];
const PRESETS = ['midnight', 'light', 'accent', 'transparent'];
const INSTANCE_PRESET_LABELS = ['Use global', 'Midnight', 'Light', 'Accent', 'Transparent'];

const TYPE_LABELS = Object.freeze({
    clock: 'Clock',
    system: 'System Monitor',
    network: 'Network',
    power: 'Power',
    capture: 'Capture',
});

const CLOCK_DEFAULTS = Object.freeze({
    showSeconds: true,
    use24Hour: true,
    showDate: true,
});

const SYSTEM_DEFAULTS = Object.freeze({
    showCpu: true,
    showMemory: true,
    showDisk: false,
    showLoad: false,
    showUptime: false,
    showTemperature: true,
    showTitle: true,
    compact: false,
});

const NETWORK_DEFAULTS = Object.freeze({
    showCurrent: true,
    showToday: true,
    showMonth: true,
    showInterface: true,
    showTrackingSince: true,
    showTitle: true,
    compact: false,
});

const POWER_DEFAULTS = Object.freeze({
    showLock: true,
    showLogout: true,
    showSuspend: true,
    showRestart: true,
    showPowerOff: true,
    showTitle: true,
    compact: false,
});

const CAPTURE_DEFAULTS = Object.freeze({
    showTitle: true,
    showFolders: true,
    showLastCapture: true,
    compact: false,
});

const DATA_DIR = GLib.build_filenamev([GLib.get_user_data_dir(), 'zorin-desktop-widgets']);

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readJson(name) {
    const path = GLib.build_filenamev([DATA_DIR, name]);
    try {
        const [ok, bytes] = Gio.File.new_for_path(path).load_contents(null);
        return ok ? JSON.parse(new TextDecoder().decode(bytes)) : null;
    } catch (error) {
        return null;
    }
}

function readWidgets() {
    const instancesDoc = readJson('instances.json');
    if (!isObject(instancesDoc) || !Array.isArray(instancesDoc.instances))
        return [];

    const layoutDoc = readJson('layout.json');
    const appearanceDoc = readJson('appearance.json');
    const layout = isObject(layoutDoc?.layout) ? layoutDoc.layout : {};
    const appearance = isObject(appearanceDoc?.appearance) ? appearanceDoc.appearance : {};

    const widgets = [];
    for (const raw of instancesDoc.instances) {
        if (!isObject(raw) || typeof raw.id !== 'string' || typeof raw.type !== 'string')
            continue;
        const defaults = raw.type === 'clock' ? CLOCK_DEFAULTS :
            raw.type === 'system' ? SYSTEM_DEFAULTS :
            raw.type === 'network' ? NETWORK_DEFAULTS :
            raw.type === 'power' ? POWER_DEFAULTS :
            raw.type === 'capture' ? CAPTURE_DEFAULTS : {};
        const settings = { ...defaults };
        if (isObject(raw.settings)) {
            for (const key of Object.keys(defaults)) {
                if (typeof raw.settings[key] === typeof defaults[key])
                    settings[key] = raw.settings[key];
            }
        }
        const flags = {
            enabled: raw.flags?.enabled !== false,
            visible: raw.flags?.visible !== false,
            paused: raw.flags?.paused === true,
            locked: raw.flags?.locked === true,
        };
        const geometry = isObject(layout[raw.id]) ? layout[raw.id] : null;
        widgets.push({
            id: raw.id,
            type: raw.type,
            settings,
            flags,
            geometry,
            appearance: normalizeAppearanceRecord(appearance[raw.id]),
        });
    }
    return widgets;
}

function iconButton(iconName, tooltip) {
    const button = new Gtk.Button({
        icon_name: iconName,
        tooltip_text: tooltip,
        valign: Gtk.Align.CENTER,
    });
    button.add_css_class('flat');
    return button;
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

export default class ZorinDesktopWidgetsPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this._window = window;
        this._closed = false;
        this._settings = this.getSettings();
        this._widgetRows = [];
        this._lastWidgetKey = null;
        this._refreshId = 0;
        this._presetChangedId = 0;
        this._intervalChangedId = 0;

        const page = new Adw.PreferencesPage({
            title: 'Widgets',
            icon_name: 'preferences-desktop-appearance-symbolic',
        });

        this._widgetsGroup = new Adw.PreferencesGroup({
            title: 'Your widgets',
            description: 'Changes apply to the running desktop while the extension is enabled.',
        });
        if (typeof this._widgetsGroup.set_header_suffix === 'function') {
            const refresh = iconButton('view-refresh-symbolic', 'Reload the widget list');
            refresh.connect('clicked', () => this._rebuildWidgets(true));
            this._widgetsGroup.set_header_suffix(refresh);
        }
        this._rebuildWidgets(true);
        page.add(this._widgetsGroup);

        const addWidgets = new Adw.PreferencesGroup({
            title: 'Add widgets',
            description: 'New widgets appear on the desktop immediately while the extension is enabled.',
        });
        for (const [type, title, subtitle] of [
            ['clock', 'Clock', 'Time and date'],
            ['system', 'System Monitor', 'CPU, memory, disk, load, uptime, and temperature'],
            ['network', 'Network', 'Live speed, today and monthly usage, and the active interface'],
            ['power', 'Power', 'One-click lock, logout, suspend, restart, and power off'],
            ['capture', 'Capture', 'Screenshots and screen recordings with optional audio'],
        ]) {
            const row = new Adw.ActionRow({ title, subtitle });
            const button = new Gtk.Button({
                label: 'Add',
                valign: Gtk.Align.CENTER,
            });
            button.connect('clicked', () => {
                this._queue({ action: 'create', type });
            });
            row.add_suffix(button);
            row.activatable_widget = button;
            addWidgets.add(row);
        }
        page.add(addWidgets);

        const appearance = new Adw.PreferencesGroup({
            title: 'Global appearance',
            description: 'Used by widgets that have the design preset set to Use global.',
        });
        const presetRow = new Adw.ComboRow({
            title: 'Default preset',
            subtitle: 'Colour and surface treatment for desktop widgets',
            model: Gtk.StringList.new(PRESET_LABELS),
        });
        const currentPreset = Math.max(0, PRESETS.indexOf(this._settings.get_string('appearance-preset')));
        presetRow.selected = currentPreset;
        let updatingPreset = false;
        presetRow.connect('notify::selected', () => {
            if (updatingPreset || this._closed)
                return;
            const preset = PRESETS[presetRow.selected];
            if (preset)
                this._settings.set_string('appearance-preset', preset);
        });
        this._presetChangedId = this._settings.connect('changed::appearance-preset', () => {
            const index = PRESETS.indexOf(this._settings.get_string('appearance-preset'));
            if (index < 0 || index === presetRow.selected)
                return;
            updatingPreset = true;
            presetRow.selected = index;
            updatingPreset = false;
        });
        appearance.add(presetRow);

        const handlesRow = new Adw.SwitchRow({
            title: 'Show resize handles',
            subtitle: 'The handle stays hidden while a widget is locked',
        });
        this._settings.bind('show-resize-handles', handlesRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        appearance.add(handlesRow);
        page.add(appearance);

        const monitor = new Adw.PreferencesGroup({
            title: 'System monitor defaults',
            description: 'Initial values for newly added system monitors. Existing widgets have their own controls above.',
        });
        const intervalRow = new Adw.SpinRow({
            title: 'Sample interval',
            subtitle: 'Seconds between shared system samples; applies to every system monitor',
            adjustment: new Gtk.Adjustment({
                lower: 2,
                upper: 60,
                step_increment: 1,
                page_increment: 5,
                value: this._settings.get_int('system-monitor-interval'),
            }),
        });
        let updatingInterval = false;
        this._intervalChangedId = this._settings.connect('changed::system-monitor-interval', () => {
            const value = this._settings.get_int('system-monitor-interval');
            if (Math.round(intervalRow.value) === value)
                return;
            updatingInterval = true;
            intervalRow.value = value;
            updatingInterval = false;
        });
        intervalRow.connect('notify::value', () => {
            if (updatingInterval || this._closed)
                return;
            const value = clamp(Math.round(intervalRow.value), 2, 60);
            if (value !== this._settings.get_int('system-monitor-interval'))
                this._settings.set_int('system-monitor-interval', value);
        });
        monitor.add(intervalRow);


        const temperatureRow = new Adw.SwitchRow({
            title: 'Show temperature by default',
            subtitle: 'Applied to new system monitor widgets',
        });
        this._settings.bind('system-monitor-show-temperature', temperatureRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        monitor.add(temperatureRow);

        page.add(monitor);
        window.add(page);
        window.add(this._buildCapturePage());

        this._refreshId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            if (this._closed) {
                this._refreshId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._rebuildWidgets(false);
            return GLib.SOURCE_CONTINUE;
        });

        window.connect('close-request', () => {
            if (this._closed)
                return;
            this._closed = true;
            if (this._refreshId) {
                GLib.source_remove(this._refreshId);
                this._refreshId = 0;
            }
            if (this._presetChangedId) {
                this._settings.disconnect(this._presetChangedId);
                this._presetChangedId = 0;
            }
            if (this._intervalChangedId) {
                this._settings.disconnect(this._intervalChangedId);
                this._intervalChangedId = 0;
            }
        });
    }

    _rebuildWidgets(force) {
        if (this._closed || !this._widgetsGroup)
            return;
        const widgets = readWidgets();
        const key = widgets.map(widget => widget.id + ':' + widget.type).join('|');
        if (!force && key === this._lastWidgetKey)
            return;
        this._lastWidgetKey = key;

        for (const row of this._widgetRows)
            this._widgetsGroup.remove(row);
        this._widgetRows = [];

        if (widgets.length === 0) {
            const empty = new Adw.ActionRow({
                title: 'No widgets yet',
                subtitle: 'Use the Add widgets section below to create one.',
            });
            empty.sensitive = false;
            this._widgetsGroup.add(empty);
            this._widgetRows.push(empty);
            return;
        }

        const totals = {};
        for (const widget of widgets)
            totals[widget.type] = (totals[widget.type] ?? 0) + 1;
        const seen = {};
        for (const widget of widgets) {
            const base = TYPE_LABELS[widget.type] ?? widget.type;
            const index = (seen[widget.type] = (seen[widget.type] ?? 0) + 1);
            const title = totals[widget.type] > 1 ? base + ' ' + index : base;
            this._widgetRows.push(this._buildWidgetRow(widget, title));
        }
    }

    _buildWidgetRow(widget, title) {
        const expander = new Adw.ExpanderRow({
            title,
            subtitle: this._subtitle(widget),
        });

        const actions = new Gtk.Box({
            spacing: 4,
            valign: Gtk.Align.CENTER,
        });
        const duplicate = iconButton('edit-copy-symbolic', 'Duplicate this widget');
        duplicate.connect('clicked', () => {
            this._queue({ action: 'duplicate', target: widget.id });
        });
        actions.append(duplicate);
        const remove = new Gtk.Button({
            label: 'Remove',
            valign: Gtk.Align.CENTER,
        });
        remove.add_css_class('flat');
        remove.add_css_class('destructive-action');
        remove.connect('clicked', () => this._confirmRemove(widget, title));
        actions.append(remove);
        expander.add_suffix(actions);

        this._addSwitch(expander, 'Visible', 'Hide without deleting the widget',
            widget.flags.visible, value => {
                widget.flags.visible = value;
                this._queueWidgetUpdate(widget);
            });
        this._addSwitch(expander, 'Lock position', 'Prevent dragging and resizing',
            widget.flags.locked, value => {
                widget.flags.locked = value;
                this._queueWidgetUpdate(widget);
            });
        this._addSwitch(expander, 'Pause updates', 'Stop this widget’s timer or system sampling',
            widget.flags.paused, value => {
                widget.flags.paused = value;
                this._queueWidgetUpdate(widget);
            });

        if (widget.type === 'clock')
            this._addClockRows(expander, widget);
        else if (widget.type === 'system')
            this._addSystemRows(expander, widget);
        else if (widget.type === 'network')
            this._addNetworkRows(expander, widget);
        else if (widget.type === 'power')
            this._addPowerRows(expander, widget);
        else if (widget.type === 'capture')
            this._addCaptureRows(expander, widget);

        this._addDesignRows(expander, widget);
        this._widgetsGroup.add(expander);
        return expander;
    }

    _addClockRows(expander, widget) {
        this._addSwitch(expander, '24-hour clock', 'Use 24-hour time instead of 12-hour AM/PM',
            widget.settings.use24Hour !== false, value => {
                widget.settings.use24Hour = value;
                this._queueWidgetUpdate(widget);
            });
        this._addSwitch(expander, 'Show seconds', 'Include seconds in the time',
            widget.settings.showSeconds !== false, value => {
                widget.settings.showSeconds = value;
                this._queueWidgetUpdate(widget);
            });
        this._addSwitch(expander, 'Show date', 'Show the weekday and date below the time',
            widget.settings.showDate !== false, value => {
                widget.settings.showDate = value;
                this._queueWidgetUpdate(widget);
            });
    }

    _addSystemRows(expander, widget) {
        for (const [key, title] of [
            ['showCpu', 'Show CPU'],
            ['showMemory', 'Show memory'],
            ['showDisk', 'Show disk usage'],
            ['showLoad', 'Show load average'],
            ['showUptime', 'Show uptime'],
            ['showTemperature', 'Show temperature'],
            ['showTitle', 'Show title'],
            ['compact', 'Compact layout'],
        ]) {
            this._addSwitch(expander, title, '', widget.settings[key] !== false, value => {
                widget.settings[key] = value;
                this._queueWidgetUpdate(widget);
            });
        }
    }

    _addNetworkRows(expander, widget) {
        for (const [key, title] of [
            ['showToday', 'Show data used today'],
            ['showMonth', 'Show data used this month'],
            ['showCurrent', 'Show current speed'],
            ['showInterface', 'Show active interface'],
            ['showTrackingSince', 'Show tracking start date'],
            ['showTitle', 'Show title'],
            ['compact', 'Compact layout'],
        ]) {
            this._addSwitch(expander, title, '', widget.settings[key] !== false, value => {
                widget.settings[key] = value;
                this._queueWidgetUpdate(widget);
            });
        }
    }

    _buildCapturePage() {
        const page = new Adw.PreferencesPage({
            title: 'Capture',
            icon_name: 'camera-photo-symbolic',
        });

        const saving = new Adw.PreferencesGroup({
            title: 'Saving',
            description: 'Choose where screenshots and recordings are stored. Defaults are created on first use.',
        });
        this._addFolderRow(saving, {
            title: 'Screenshots folder',
            subtitle: 'PNG files',
            key: 'capture-screenshot-folder',
            fallback: defaultScreenshotFolder(),
        });
        this._addFolderRow(saving, {
            title: 'Recordings folder',
            subtitle: 'WebM files with optional Opus audio',
            key: 'capture-recording-folder',
            fallback: defaultRecordingFolder(),
        });
        this._addEntryRow(saving, 'Screenshot name prefix', 'Appears before the date and time',
            'capture-screenshot-prefix');
        this._addEntryRow(saving, 'Recording name prefix', 'Appears before the date and time',
            'capture-recording-prefix');

        this._addSpinRow(saving, 'Screenshot delay', 'Seconds to wait before taking the picture',
            'capture-screenshot-delay', 0, 10, 1,
            this._settings.get_int('capture-screenshot-delay'));
        this._addSwitchRow(saving, 'Copy screenshots to clipboard', 'Copies the PNG after saving',
            'capture-screenshot-copy');
        this._addSwitchRow(saving, 'Include cursor in screenshots', 'Applies to full-screen and window captures',
            'capture-screenshot-cursor');
        page.add(saving);

        const recording = new Adw.PreferencesGroup({
            title: 'Recording',
            description: 'Native GNOME screen recording, with optional audio mixed in after you stop.',
        });
        this._addSpinRow(recording, 'Frame rate', 'Frames per second; higher values use more CPU',
            'capture-recording-fps', 15, 60, 1,
            this._settings.get_int('capture-recording-fps'));
        this._addSpinRow(recording, 'Countdown', 'Seconds before recording starts',
            'capture-recording-countdown', 0, 10, 1,
            this._settings.get_int('capture-recording-countdown'));
        this._addSpinRow(recording, 'Maximum duration', 'Seconds; 0 means record until stopped',
            'capture-recording-max-duration', 0, 7200, 30,
            this._settings.get_int('capture-recording-max-duration'));
        this._addSwitchRow(recording, 'Show cursor in recordings', 'Uses the native GNOME setting',
            'capture-recording-cursor');
        page.add(recording);

        const audio = new Adw.PreferencesGroup({
            title: 'Audio',
            description: 'Audio is recorded through PipeWire alongside the native video and muxed when you stop. Select Automatic unless you need a specific device.',
        });
        const audioModes = ['none', 'microphone', 'system', 'both'];
        const audioLabels = ['No audio', 'Microphone', 'System audio', 'Microphone + system'];
        this._addComboRow(audio, 'Audio source', 'Default is off for privacy',
            audioLabels, Math.max(0, audioModes.indexOf(this._settings.get_string('capture-audio-mode'))),
            index => this._settings.set_string('capture-audio-mode', audioModes[index]));

        const micRow = new Adw.ComboRow({
            title: 'Microphone device',
            subtitle: 'Automatic uses the current default input',
        });
        audio.add(micRow);
        const outputRow = new Adw.ComboRow({
            title: 'System audio device',
            subtitle: 'Automatic records the current default output monitor',
        });
        audio.add(outputRow);
        this._populateAudioDevices(micRow, outputRow);

        this._addSpinRow(audio, 'Audio gain', '0.0 to 2.0; 1.0 is unchanged',
            'capture-audio-gain', 0, 2, 0.05,
            this._settings.get_double('capture-audio-gain'), 2, true);
        this._addComboRow(audio, 'Channels', 'Mono is smaller; stereo preserves separation',
            ['Mono', 'Stereo'], this._settings.get_int('capture-audio-channels') === 1 ? 0 : 1,
            index => this._settings.set_int('capture-audio-channels', index === 0 ? 1 : 2));
        const bitrates = [32, 64, 96, 128, 192];
        this._addComboRow(audio, 'Opus bitrate', 'Higher values preserve more detail',
            bitrates.map(value => value + ' kbps'),
            Math.max(0, bitrates.indexOf(this._settings.get_int('capture-audio-bitrate'))),
            index => this._settings.set_int('capture-audio-bitrate', bitrates[index]));
        audio.add(new Adw.ActionRow({
            title: 'Audio notes',
            subtitle: 'System audio is captured from a PipeWire output monitor. Apps that block monitor capture may produce silence.',
            activatable: false,
        }));
        page.add(audio);

        const access = new Adw.PreferencesGroup({
            title: 'Access',
            description: 'Open Capture without leaving a full-screen app.',
        });
        this._addSwitchRow(access, 'Floating capture button', 'Draggable button on the desktop; click to open Capture',
            'capture-floating-button');
        this._addSwitchRow(access, 'Quick Settings tile', 'Also show Capture in the system menu',
            'capture-quick-settings');
        this._addShortcutRow(access, 'Capture panel shortcut',
            'Opens the full-screen screenshot and recording panel', 'capture-overlay-shortcut');
        this._addShortcutRow(access, 'Start / stop recording shortcut',
            'Starts a full-screen recording, or stops the active one', 'capture-record-shortcut');
        page.add(access);

        return page;
    }

    _addFolderRow(group, {title, subtitle, key, fallback}) {
        const row = new Adw.ActionRow({
            title,
            subtitle: this._settings.get_string(key) || fallback,
        });
        const choose = new Gtk.Button({label: 'Choose…', valign: Gtk.Align.CENTER});
        choose.connect('clicked', () => this._chooseFolder(row, key, title, fallback));
        row.add_suffix(choose);
        const reset = iconButton('edit-clear-symbolic', 'Use the default folder');
        reset.connect('clicked', () => {
            this._settings.set_string(key, '');
            row.subtitle = fallback;
        });
        row.add_suffix(reset);
        group.add(row);
    }

    _chooseFolder(row, key, title, fallback) {
        try {
            const dialog = new Gtk.FileDialog({title: 'Choose ' + title});
            const current = this._settings.get_string(key) || fallback;
            if (current && GLib.file_test(current, GLib.FileTest.EXISTS))
                dialog.set_initial_folder(Gio.File.new_for_path(current));
            dialog.select_folder(this._window, null, (dialogObject, result) => {
                try {
                    const folder = dialogObject.select_folder_finish(result);
                    const path = folder?.get_path();
                    if (!path || this._closed)
                        return;
                    this._settings.set_string(key, path);
                    row.subtitle = path;
                } catch (error) {
                    // Closing the chooser is not an error worth reporting.
                }
            });
        } catch (error) {
            // A missing portal or chooser should not break the preferences window.
        }
    }

    _addEntryRow(group, title, subtitle, key) {
        const row = new Adw.ActionRow({title, subtitle});
        const entry = new Gtk.Entry({
            text: this._settings.get_string(key),
            width_chars: 20,
            valign: Gtk.Align.CENTER,
        });
        entry.connect('changed', () => {
            if (!this._closed)
                this._settings.set_string(key, entry.get_text());
        });
        row.add_suffix(entry);
        row.activatable_widget = entry;
        group.add(row);
        return row;
    }

    _addSwitchRow(group, title, subtitle, key) {
        const row = new Adw.SwitchRow({title, subtitle});
        this._settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(row);
        return row;
    }

    _addSpinRow(group, title, subtitle, key, lower, upper, step, value, digits = 0, double = false) {
        const row = new Adw.SpinRow({
            title,
            subtitle,
            digits,
            adjustment: new Gtk.Adjustment({
                lower,
                upper,
                step_increment: step,
                page_increment: step * 5,
                value,
            }),
        });
        let syncing = false;
        row.connect('notify::value', () => {
            if (syncing || this._closed)
                return;
            const next = Math.max(lower, Math.min(upper, row.value));
            if (double)
                this._settings.set_double(key, next);
            else
                this._settings.set_int(key, Math.round(next));
        });
        group.add(row);
        return row;
    }

    _addComboRow(group, title, subtitle, labels, selected, callback) {
        const row = new Adw.ComboRow({
            title,
            subtitle,
            model: Gtk.StringList.new(labels),
        });
        row.selected = Math.max(0, Math.min(labels.length - 1, selected));
        row.connect('notify::selected', () => {
            if (!this._closed)
                callback(row.selected);
        });
        group.add(row);
        return row;
    }

    _addShortcutRow(group, title, subtitle, key) {
        const row = new Adw.ActionRow({title, subtitle});
        const current = this._settings.get_strv(key)[0] ?? '';
        const entry = new Gtk.Entry({
            text: current,
            width_chars: 18,
            valign: Gtk.Align.CENTER,
            placeholder_text: '<Super><Shift>s',
        });
        const apply = new Gtk.Button({label: 'Apply', valign: Gtk.Align.CENTER});
        apply.connect('clicked', () => {
            const text = entry.get_text().trim();
            entry.remove_css_class('error');
            let valid = false;
            try {
                const parsed = Gtk.accelerator_parse(text);
                valid = Boolean(parsed?.[0]);
            } catch (error) {
                valid = false;
            }
            if (text.length === 0) {
                this._settings.set_strv(key, []);
                row.subtitle = subtitle + ' • Disabled';
                return;
            }
            if (!valid) {
                entry.add_css_class('error');
                return;
            }
            this._settings.set_strv(key, [text]);
            row.subtitle = subtitle + '  •  ' + text;
        });
        row.add_suffix(entry);
        row.add_suffix(apply);
        group.add(row);
        return row;
    }

    async _populateAudioDevices(micRow, outputRow) {
        try {
            const sources = await listAudioSources({refresh: true});
            if (this._closed)
                return;
            this._fillDeviceRow(micRow, sources.microphones, 'capture-audio-device',
                'Automatic microphone');
            this._fillDeviceRow(outputRow, sources.outputs, 'capture-audio-system-device',
                'Automatic output monitor');
        } catch (error) {
            if (micRow)
                micRow.subtitle = 'Could not list PipeWire devices; Automatic will be used.';
        }
    }

    _fillDeviceRow(row, devices, key, automaticLabel) {
        if (!row)
            return;
        const labels = [automaticLabel];
        const ids = [''];
        for (const device of devices ?? []) {
            labels.push(device.description);
            ids.push(device.id);
        }
        row.model = Gtk.StringList.new(labels);
        const configured = this._settings.get_string(key);
        const index = Math.max(0, ids.indexOf(configured));
        row.selected = index;
        row.connect('notify::selected', () => {
            if (this._closed)
                return;
            this._settings.set_string(key, ids[row.selected] ?? '');
        });
    }
    _addPowerRows(expander, widget) {
        expander.add_row(new Adw.ActionRow({
            title: 'Actions run immediately',
            subtitle: 'There is no confirmation. Save work before using Log out, Restart, or Power off.',
            activatable: false,
        }));
        for (const [key, title] of [
            ['showLock', 'Show Lock screen'],
            ['showLogout', 'Show Log out'],
            ['showSuspend', 'Show Suspend'],
            ['showRestart', 'Show Restart'],
            ['showPowerOff', 'Show Power off'],
            ['showTitle', 'Show title'],
            ['compact', 'Compact layout'],
        ]) {
            this._addSwitch(expander, title, '', widget.settings[key] !== false, value => {
                widget.settings[key] = value;
                this._queueWidgetUpdate(widget);
            });
        }
    }

    _addCaptureRows(expander, widget) {
        for (const [key, title] of [
            ['showTitle', 'Show title'],
            ['showFolders', 'Show folder shortcuts'],
            ['showLastCapture', 'Show last capture'],
            ['compact', 'Compact layout'],
        ]) {
            this._addSwitch(expander, title, '', widget.settings[key] !== false, value => {
                widget.settings[key] = value;
                this._queueWidgetUpdate(widget);
            });
        }
    }

    _addDesignRows(expander, widget) {
        const presetRow = new Adw.ComboRow({
            title: 'Design preset',
            subtitle: 'Override the global preset for this widget',
            model: Gtk.StringList.new(INSTANCE_PRESET_LABELS),
        });
        const current = Math.max(0, INSTANCE_PRESETS.indexOf(widget.appearance.preset));
        presetRow.selected = current;
        presetRow.connect('notify::selected', () => {
            if (this._closed)
                return;
            widget.appearance = {
                ...widget.appearance,
                preset: INSTANCE_PRESETS[presetRow.selected] ?? 'default',
            };
            this._queueWidgetUpdate(widget);
        });
        expander.add_row(presetRow);

        const radius = Number.isFinite(widget.appearance.overrides.borderRadius)
            ? widget.appearance.overrides.borderRadius : 16;
        const radiusRow = new Adw.SpinRow({
            title: 'Corner radius',
            subtitle: 'Pixels; the default surface uses 16',
            adjustment: new Gtk.Adjustment({
                lower: 0,
                upper: 64,
                step_increment: 1,
                page_increment: 4,
                value: radius,
            }),
        });
        radiusRow.connect('notify::value', () => {
            if (this._closed)
                return;
            const value = clamp(Math.round(radiusRow.value), 0, 64);
            if (widget.appearance.overrides.borderRadius === value)
                return;
            widget.appearance = {
                ...widget.appearance,
                overrides: { ...widget.appearance.overrides, borderRadius: value },
            };
            this._queueWidgetUpdate(widget);
        });
        expander.add_row(radiusRow);

        const opacityPercent = Math.round((widget.appearance.overrides.opacity ?? 1) * 100);
        const opacityRow = new Adw.SpinRow({
            title: 'Surface opacity',
            subtitle: 'Percentage; 100 keeps the preset fully opaque',
            adjustment: new Gtk.Adjustment({
                lower: 40,
                upper: 100,
                step_increment: 5,
                page_increment: 10,
                value: opacityPercent,
            }),
        });
        opacityRow.digits = 0;
        opacityRow.connect('notify::value', () => {
            if (this._closed)
                return;
            const percent = clamp(Math.round(opacityRow.value), 40, 100);
            const overrides = { ...widget.appearance.overrides };
            if (percent >= 100)
                delete overrides.opacity;
            else
                overrides.opacity = percent / 100;
            widget.appearance = { ...widget.appearance, overrides };
            this._queueWidgetUpdate(widget);
        });
        expander.add_row(opacityRow);
    }

    _addSwitch(expander, title, subtitle, active, callback) {
        const row = new Adw.SwitchRow({ title, subtitle });
        row.active = Boolean(active);
        row.connect('notify::active', () => {
            if (!this._closed)
                callback(Boolean(row.active));
        });
        expander.add_row(row);
        return row;
    }

    _queueWidgetUpdate(widget) {
        this._queue({
            action: 'update',
            target: widget.id,
            settings: { ...widget.settings },
            appearance: {
                ...widget.appearance,
                overrides: { ...widget.appearance.overrides },
            },
            flags: { ...widget.flags },
        });
    }

    _subtitle(widget) {
        const label = TYPE_LABELS[widget.type] ?? widget.type;
        const size = widget.geometry && Number.isFinite(widget.geometry.width) &&
            Number.isFinite(widget.geometry.height)
            ? widget.geometry.width + '×' + widget.geometry.height : '';
        let state = 'On desktop';
        if (!widget.flags.visible)
            state = 'Hidden';
        else if (widget.flags.locked)
            state = 'Locked';
        else if (widget.flags.paused)
            state = 'Paused';
        return [label, size, state].filter(Boolean).join(' • ');
    }

    _confirmRemove(widget, title) {
        const remove = () => this._queue({ action: 'remove', target: widget.id });
        if (!Adw.MessageDialog || !(this._window instanceof Gtk.Window)) {
            remove();
            return;
        }
        const dialog = new Adw.MessageDialog({
            transient_for: this._window,
            heading: 'Remove ' + title + '?',
            body: 'The widget and its saved position and settings will be removed.',
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('remove', 'Remove');
        dialog.set_response_appearance('remove', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.set_close_response('cancel');
        dialog.connect('response', (dialog, response) => {
            if (response === 'remove' && !this._closed)
                remove();
            dialog.destroy();
        });
        dialog.present();
    }

    _queue(payload) {
        if (this._closed || !this._settings)
            return;
        try {
            this._settings.set_string('pending-action', JSON.stringify({
                id: GLib.uuid_string_random(),
                ...payload,
            }));
        } catch (error) {
            // The extension can be disabled during the write; leave the UI open.
        }
    }
}
