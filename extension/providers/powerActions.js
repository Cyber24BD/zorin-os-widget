import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const SESSION = Object.freeze({
    bus: 'session',
    destination: 'org.gnome.SessionManager',
    path: '/org/gnome/SessionManager',
    interface: 'org.gnome.SessionManager',
});

export const POWER_ACTIONS = Object.freeze({
    lock: Object.freeze({
        label: 'Lock screen',
        icon: 'system-lock-screen-symbolic',
        bus: 'session',
        destination: 'org.gnome.ScreenSaver',
        path: '/org/gnome/ScreenSaver',
        interface: 'org.gnome.ScreenSaver',
        method: 'Lock',
        parameters: 'none',
        destructive: false,
    }),
    logout: Object.freeze({
        label: 'Log out',
        icon: 'system-log-out-symbolic',
        ...SESSION,
        method: 'Logout',
        parameters: 'logout',
        destructive: true,
    }),
    suspend: Object.freeze({
        label: 'Suspend',
        icon: 'media-playback-pause-symbolic',
        bus: 'system',
        destination: 'org.freedesktop.login1',
        path: '/org/freedesktop/login1',
        interface: 'org.freedesktop.login1.Manager',
        method: 'Suspend',
        parameters: 'suspend',
        destructive: false,
    }),
    restart: Object.freeze({
        label: 'Restart',
        icon: 'system-reboot-symbolic',
        ...SESSION,
        method: 'Reboot',
        parameters: 'none',
        destructive: true,
    }),
    powerOff: Object.freeze({
        label: 'Power off',
        icon: 'system-shutdown-symbolic',
        ...SESSION,
        method: 'Shutdown',
        parameters: 'none',
        destructive: true,
    }),
});

export const POWER_ACTION_KEYS = Object.freeze([
    'lock',
    'logout',
    'suspend',
    'restart',
    'powerOff',
]);

export function actionParameters(actionKey) {
    switch (actionKey) {
    case 'logout':
        // Mode 1 asks the session manager to log out without a second prompt.
        return new GLib.Variant('(u)', [1]);
    case 'suspend':
        return new GLib.Variant('(b)', [false]);
    case 'lock':
    case 'restart':
    case 'powerOff':
        return null;
    default:
        return undefined;
    }
}

export function invokePowerAction(actionKey, options = {}) {
    const action = POWER_ACTIONS[actionKey];
    if (!action)
        return Promise.reject(new Error('Unknown power action: ' + actionKey));

    const sessionBus = options.sessionBus === undefined ? Gio.DBus.session : options.sessionBus;
    const systemBus = options.systemBus === undefined ? Gio.DBus.system : options.systemBus;
    const bus = action.bus === 'system' ? systemBus : sessionBus;
    if (!bus)
        return Promise.reject(new Error('The ' + action.bus + ' D-Bus is unavailable'));

    const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs : 30000;
    const parameters = actionParameters(actionKey);

    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (connection, result) => {
            if (settled)
                return;
            settled = true;
            try {
                connection.call_finish(result);
                resolve();
            } catch (error) {
                reject(error);
            }
        };
        try {
            bus.call(
                action.destination,
                action.path,
                action.interface,
                action.method,
                parameters,
                null,
                Gio.DBusCallFlags.NONE,
                timeoutMs,
                null,
                finish,
            );
        } catch (error) {
            settled = true;
            reject(error);
        }
    });
}