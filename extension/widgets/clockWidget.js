import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

const DEFAULT_SETTINGS = Object.freeze({
    showSeconds: true,
    use24Hour: true,
    showDate: true,
});

function validateSettings(raw) {
    const settings = { ...DEFAULT_SETTINGS };
    if (raw && typeof raw === 'object') {
        if (typeof raw.showSeconds === 'boolean')
            settings.showSeconds = raw.showSeconds;
        if (typeof raw.use24Hour === 'boolean')
            settings.use24Hour = raw.use24Hour;
        if (typeof raw.showDate === 'boolean')
            settings.showDate = raw.showDate;
    }
    return settings;
}

class ClockView {
    constructor({ settings, diagnostics }) {
        this._diagnostics = diagnostics;
        this._settings = validateSettings(settings);
        this._running = false;
        this._timerId = 0;
        this._destroyed = false;

        this._timeLabel = new St.Label({
            text: '',
            style_class: 'zorin-widgets-clock-time',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._dateLabel = new St.Label({
            text: '',
            style_class: 'zorin-widgets-clock-date',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this.actor = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            y_expand: true,
            style_class: 'zorin-widgets-clock-content',
        });
        this.actor.add_child(this._timeLabel);
        this.actor.add_child(this._dateLabel);
        this._tick();
    }

    get running() {
        return this._running;
    }

    start() {
        if (this._running || this._destroyed)
            return;
        this._running = true;
        this._tick();
        this._schedule();
    }

    stop() {
        this._running = false;
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
    }

    setSettings(raw) {
        if (this._destroyed)
            return;
        this._settings = validateSettings(raw);
        this._tick();
        if (this._running) {
            this.stop();
            this.start();
        }
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this.stop();
        if (this.actor) {
            this.actor.destroy();
            this.actor = null;
        }
        this._timeLabel = null;
        this._dateLabel = null;
    }

    _schedule() {
        const now = GLib.DateTime.new_now_local();
        const micros = now.get_microsecond() / 1000;
        let delay;
        if (this._settings.showSeconds) {
            delay = 1000 - Math.floor(micros);
        } else {
            delay = (60 - now.get_second()) * 1000 - Math.floor(micros);
            if (delay <= 0)
                delay = 1000;
        }
        delay = Math.max(50, Math.floor(delay));
        this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._timerId = 0;
            if (!this._running || this._destroyed)
                return GLib.SOURCE_REMOVE;
            this._tick();
            this._schedule();
            return GLib.SOURCE_REMOVE;
        });
    }

    _tick() {
        if (this._destroyed || !this._timeLabel || !this._dateLabel)
            return;
        const now = GLib.DateTime.new_now_local();
        let timeFormat;
        if (this._settings.use24Hour)
            timeFormat = this._settings.showSeconds ? '%H:%M:%S' : '%H:%M';
        else
            timeFormat = this._settings.showSeconds ? '%I:%M:%S %p' : '%I:%M %p';
        this._timeLabel.text = now.format(timeFormat) ?? '';
        this._dateLabel.text = now.format('%a, %d %b') ?? '';
        this._dateLabel.visible = this._settings.showDate;
    }
}

export const clockWidgetDefinition = {
    id: 'clock',
    name: 'Clock',
    version: 1,
    apiVersion: 1,
    category: 'time',
    description: 'Local time and date, with optional seconds.',
    defaultSize: { width: 232, height: 96 },
    minSize: { width: 180, height: 84 },
    maxSize: { width: 520, height: 360 },
    defaultSettings: DEFAULT_SETTINGS,
    validateSettings,
    create: ({ settings, diagnostics }) => new ClockView({ settings, diagnostics }),
};
