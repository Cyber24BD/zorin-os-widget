import {
    POWER_ACTIONS,
    POWER_ACTION_KEYS,
    actionParameters,
    invokePowerAction,
} from '../extension/providers/powerActions.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function assertEqual(actual, expected, message) {
    if (actual !== expected)
        throw new Error(message + ': expected ' + JSON.stringify(expected) +
            ', got ' + JSON.stringify(actual));
}

class FakeBus {
    constructor() {
        this.calls = [];
        this.failFinish = null;
    }

    call(destination, path, interfaceName, method, parameters, replyType,
        flags, timeout, cancellable, callback) {
        this.calls.push({
            destination, path, interfaceName, method, parameters, replyType,
            flags, timeout, cancellable,
        });
        callback(this, { ok: true });
        return 1;
    }

    call_finish(result) {
        if (this.failFinish)
            throw new Error(this.failFinish);
        return result;
    }
}

async function expectReject(promise, fragment, message) {
    try {
        await promise;
    } catch (error) {
        assert(error.message.includes(fragment), message + ': ' + error.message);
        return;
    }
    throw new Error(message + ': call unexpectedly succeeded');
}

async function main() {
    assertEqual(POWER_ACTION_KEYS.join(','), 'lock,logout,suspend,restart,powerOff',
        'action order');
    assertEqual(Object.keys(POWER_ACTIONS).length, 5, 'five actions registered');

    const sessionBus = new FakeBus();
    const systemBus = new FakeBus();
    const options = { sessionBus, systemBus };

    await invokePowerAction('lock', options);
    assertEqual(sessionBus.calls.length, 1, 'lock uses one call');
    const lock = sessionBus.calls[0];
    assertEqual(lock.destination, 'org.gnome.ScreenSaver', 'lock destination');
    assertEqual(lock.path, '/org/gnome/ScreenSaver', 'lock path');
    assertEqual(lock.interfaceName, 'org.gnome.ScreenSaver', 'lock interface');
    assertEqual(lock.method, 'Lock', 'lock method');
    assertEqual(lock.parameters, null, 'lock has no parameters');
    assertEqual(lock.timeout, 30000, 'default D-Bus timeout');

    await invokePowerAction('logout', options);
    const logout = sessionBus.calls[1];
    assertEqual(logout.destination, 'org.gnome.SessionManager', 'logout destination');
    assertEqual(logout.method, 'Logout', 'logout method');
    assertEqual(logout.parameters.deepUnpack().join(','), '1', 'logout does not re-prompt');

    await invokePowerAction('suspend', options);
    assertEqual(systemBus.calls.length, 1, 'suspend uses the system bus');
    const suspend = systemBus.calls[0];
    assertEqual(suspend.destination, 'org.freedesktop.login1', 'suspend destination');
    assertEqual(suspend.interfaceName, 'org.freedesktop.login1.Manager', 'suspend interface');
    assertEqual(suspend.method, 'Suspend', 'suspend method');
    assertEqual(suspend.parameters.deepUnpack().join(','), 'false', 'suspend is non-interactive');

    await invokePowerAction('restart', options);
    await invokePowerAction('powerOff', options);
    assertEqual(sessionBus.calls[2].method, 'Reboot', 'restart method');
    assertEqual(sessionBus.calls[3].method, 'Shutdown', 'power-off method');
    assertEqual(sessionBus.calls[2].parameters, null, 'restart has no parameters');
    assertEqual(sessionBus.calls[3].parameters, null, 'power-off has no parameters');
    assertEqual(sessionBus.calls[3].timeout, 30000, 'power-off timeout');

    assertEqual(actionParameters('unknown'), undefined, 'unknown parameters undefined');
    assertEqual(actionParameters('lock'), null, 'lock parameters null');

    await expectReject(invokePowerAction('missing', options), 'Unknown power action',
        'unknown action rejected');
    await expectReject(invokePowerAction('lock', { sessionBus: null, systemBus }),
        'session D-Bus is unavailable', 'missing session bus rejected');
    await expectReject(invokePowerAction('suspend', { sessionBus, systemBus: null }),
        'system D-Bus is unavailable', 'missing system bus rejected');

    const failing = new FakeBus();
    failing.failFinish = 'permission denied';
    await expectReject(invokePowerAction('powerOff', { sessionBus: failing, systemBus }),
        'permission denied', 'D-Bus errors reach the caller');

    print('power action tests OK');
}

try {
    await main();
} catch (error) {
    printerr(error.message);
    printerr(error.stack ?? String(error));
    imports.system.exit(1);
}