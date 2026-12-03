import GLib from 'gi://GLib';

import {
    defaultScreenshotFolder,
    isUsableArea,
    resolveFolder,
    sanitizePrefix,
    timestampFor,
    uniquePath,
} from '../extension/providers/captureUtils.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function assertEqual(actual, expected, message) {
    if (actual !== expected) {
        throw new Error(message + ': expected ' + JSON.stringify(expected) +
            ', got ' + JSON.stringify(actual));
    }
}

function main() {
    assertEqual(sanitizePrefix(' My/Screen:shot? ', 'Fallback'), 'MyScreenshot',
        'prefix removes unsafe characters');
    assertEqual(sanitizePrefix('', 'Screenshot'), 'Screenshot', 'empty prefix fallback');
    assertEqual(sanitizePrefix('...hidden'), 'hidden', 'leading dots removed');
    assertEqual(sanitizePrefix('x'.repeat(120)).length, 80, 'prefix length limit');

    assertEqual(defaultScreenshotFolder('/tmp/pics'), '/tmp/pics/Screenshots',
        'screenshot folder suffix');
    assertEqual(resolveFolder('', '/tmp/default'), '/tmp/default', 'empty folder fallback');
    assertEqual(resolveFolder('~/Pictures', '/tmp/default'),
        GLib.build_filenamev([GLib.get_home_dir(), 'Pictures']), 'home-relative folder');
    assertEqual(resolveFolder('/tmp/custom', '/tmp/default'), '/tmp/custom',
        'absolute folder preserved');

    const stamp = timestampFor();
    assert(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/.test(stamp),
        'timestamp format: ' + stamp);
    const existing = new Set(['/tmp/Shot.png', '/tmp/Shot-2.png']);
    assertEqual(uniquePath('/tmp', 'Shot', '.png', path => existing.has(path)),
        '/tmp/Shot-3.png', 'unique path suffix');
    assertEqual(uniquePath('/tmp', 'Shot', 'png', () => false), '/tmp/Shot.png',
        'extension dot is optional');
    assert(isUsableArea({x: 0, y: 0, width: 8, height: 8}), 'minimum area accepted');
    assert(!isUsableArea({x: 0, y: 0, width: 7, height: 8}), 'small area rejected');
    assert(!isUsableArea(null), 'null area rejected');

    print('capture tests OK');
}

try {
    main();
} catch (error) {
    printerr(error.message);
    printerr(error.stack ?? String(error));
    imports.system.exit(1);
}
