import {
    NetworkUsageProvider,
    defaultNetworkUsage,
    formatNetworkBytes,
    formatNetworkRate,
    localDayKey,
    localMonthKey,
    parseDefaultRoute,
    parseNetDev,
    validateNetworkUsage,
} from '../extension/providers/networkUsage.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function assertEqual(actual, expected, message) {
    if (actual !== expected)
        throw new Error(message + ': expected ' + JSON.stringify(expected) +
            ', got ' + JSON.stringify(actual));
}

function route(iface, metric = 100) {
    return [
        'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT',
        iface + '\t00000000\t0100000A\t0003\t0\t0\t' + metric +
            '\t00000000\t0\t0\t0',
    ].join('\n');
}

function netdev(iface, rx, tx) {
    return [
        'Inter-|   Receive                                                |  Transmit',
        ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
        '    lo: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0',
        '  ' + iface + ': ' + rx + ' 0 0 0 0 0 0 0 ' + tx + ' 0 0 0 0 0 0 0',
    ].join('\n');
}

class FakeStore {
    constructor(data) {
        this.data = data;
        this.saved = [];
    }

    async load() {
        return { data: JSON.parse(JSON.stringify(this.data)), status: 'ok' };
    }

    async save(name, data) {
        this.saved.push({ name, data });
        this.data = JSON.parse(JSON.stringify(data));
    }
}

function makeReads(readState) {
    return async path => {
        if (path === '/proc/net/route')
            return readState.route;
        if (path === '/proc/net/dev')
            return readState.netdev;
        if (path === '/proc/sys/kernel/random/boot_id')
            return readState.bootId + '\n';
        if (path.startsWith('/sys/class/net/') && path.endsWith('/operstate'))
            return (readState.link ?? 'up') + '\n';
        throw new Error('unexpected read ' + path);
    };
}

function initialUsage(now, iface) {
    const state = defaultNetworkUsage(now);
    state.bootId = 'boot-a';
    state.lastIface = '';
    state.interfaces = Object.create(null);
    state.interfaces[iface] = { rx: 1000, tx: 2000, at: now };
    return state;
}

async function main() {
    assertEqual(localDayKey(new Date(2026, 5, 2)), '2026-06-02', 'day key');
    assertEqual(localMonthKey(new Date(2026, 5, 2)), '2026-06', 'month key');
    assertEqual(formatNetworkBytes(1024 * 1024), '1.00 MiB', 'format bytes');
    assertEqual(formatNetworkRate(1024), '1.00 KiB/s', 'format rate');

    assertEqual(parseDefaultRoute(route('enp0s3')), 'enp0s3', 'route parser');
    assertEqual(parseNetDev(netdev('enp0s3', 123, 456), 'enp0s3').rxBytes, 123,
        'netdev rx');
    assertEqual(parseNetDev(netdev('enp0s3', 123, 456), 'enp0s3').txBytes, 456,
        'netdev tx');

    const now = new Date(2026, 5, 2, 23, 59, 50).getTime();
    const iface = 'enp0s3';
    const store = new FakeStore(initialUsage(now, iface));
    const reads = {
        route: route(iface),
        netdev: netdev(iface, 1000, 2000),
        bootId: 'boot-a',
        link: 'up',
    };
    let clock = now;
    const provider = new NetworkUsageProvider({
        store,
        now: () => clock,
        readText: makeReads(reads),
    });
    assertEqual(await provider.load(), 'ok', 'load status');

    let snapshot = await provider.collect();
    assertEqual(snapshot.today.rx, 0, 'baseline adds nothing');
    assertEqual(snapshot.rxPerSec, null, 'baseline has no rate');
    assertEqual(snapshot.iface, iface, 'active interface');

    clock += 5000;
    reads.netdev = netdev(iface, 2000, 2200);
    snapshot = await provider.collect();
    assertEqual(snapshot.today.rx, 1000, 'today rx');
    assertEqual(snapshot.today.tx, 200, 'today tx');
    assertEqual(snapshot.month.rx, 1000, 'month rx');
    assertEqual(snapshot.rxPerSec, 200, 'rx rate');
    assertEqual(snapshot.txPerSec, 40, 'tx rate');

    clock = new Date(2026, 5, 3, 0, 0, 5).getTime();
    reads.netdev = netdev(iface, 2300, 2260);
    snapshot = await provider.collect();
    assertEqual(snapshot.today.rx, 300, 'new day rx');
    assertEqual(snapshot.today.tx, 60, 'new day tx');
    assertEqual(snapshot.month.rx, 1300, 'month carries over');

    clock = new Date(2026, 6, 1, 0, 0, 5).getTime();
    reads.netdev = netdev(iface, 2800, 2360);
    snapshot = await provider.collect();
    assertEqual(snapshot.today.rx, 0, 'new month has a fresh day');
    assertEqual(snapshot.month.rx, 0, 'new month is fresh');
    assertEqual(snapshot.rxPerSec, null, 'long gap has no rate');

    reads.bootId = 'boot-b';
    reads.netdev = netdev(iface, 5, 5);
    clock += 5000;
    snapshot = await provider.collect();
    assertEqual(snapshot.today.rx, 0, 'reboot adds nothing');
    assertEqual(snapshot.month.rx, 0, 'reboot preserves empty month');

    reads.netdev = netdev(iface, 1, 1);
    clock += 5000;
    snapshot = await provider.collect();
    assertEqual(snapshot.rxPerSec, null, 'counter reset has no rate');
    assertEqual(snapshot.today.rx, 0, 'counter reset adds nothing');

    clock += 10 * 60 * 1000;
    reads.netdev = netdev(iface, 999999, 999999);
    snapshot = await provider.collect();
    assertEqual(snapshot.today.rx, 0, 'long gap adds nothing');

    reads.route = route('wlan0');
    reads.netdev = netdev('wlan0', 5000, 6000);
    clock += 5000;
    snapshot = await provider.collect();
    assertEqual(snapshot.iface, 'wlan0', 'interface switched');
    assertEqual(snapshot.today.rx, 0, 'first sample on new interface adds nothing');

    await provider.flush();
    assert(store.saved.length >= 1, 'usage was persisted');
    const saved = store.saved[store.saved.length - 1].data;
    assertEqual(saved.version, 1, 'saved version');
    assertEqual(saved.bootId, 'boot-b', 'saved boot id');
    assert(saved.days['2026-06-03'], 'saved history day');

    const freshStore = new FakeStore(null);
    const freshReads = {
        route: route('enp0s3'),
        netdev: netdev('enp0s3', 10, 20),
        bootId: 'boot-c',
        link: 'up',
    };
    const fresh = new NetworkUsageProvider({
        store: freshStore,
        now: () => now,
        readText: makeReads(freshReads),
    });
    assertEqual(await fresh.load(), 'ok', 'null document loads');
    const freshSnapshot = await fresh.collect();
    assertEqual(freshSnapshot.today.rx, 0, 'null document starts at zero');
    assertEqual(freshSnapshot.iface, 'enp0s3', 'null document finds interface');

    let rejected = false;
    try {
        validateNetworkUsage({ version: 99 });
    } catch (e) {
        rejected = true;
    }
    assert(rejected, 'wrong version rejected');

    print('network usage tests OK');
}

main().catch(error => {
    printerr(error.message);
    printerr(error.stack ?? String(error));
    imports.system.exit(1);
});
