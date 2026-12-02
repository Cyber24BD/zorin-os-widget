import GLib from 'gi://GLib';

import {parsePwDump} from '../extension/providers/audioSources.js';
import {
    audioModeLabel,
    buildAudioMixArgs,
    buildMuxArgs,
    buildPwRecordArgs,
    clamp,
    containerForVideo,
    defaultRecordingFolder,
    defaultScreenshotFolder,
    formatElapsed,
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
    assertEqual(clamp(5, 0, 3), 3, 'clamp upper');
    assertEqual(clamp(-5, 0, 3), 0, 'clamp lower');
    assertEqual(sanitizePrefix('  My/Screen:shot?  ', 'Fallback'), 'MyScreenshot',
        'prefix removes unsafe characters');
    assertEqual(sanitizePrefix('', 'Screenshot'), 'Screenshot', 'empty prefix fallback');
    assertEqual(sanitizePrefix('...hidden'), 'hidden', 'leading dots removed');
    assertEqual(sanitizePrefix('x'.repeat(120)).length, 80, 'prefix length limit');

    assertEqual(defaultScreenshotFolder('/tmp/pics'), '/tmp/pics/Screenshots',
        'screenshot folder suffix');
    assertEqual(defaultRecordingFolder('/tmp/vids'), '/tmp/vids/Screencasts',
        'recording folder suffix');
    assertEqual(resolveFolder('', '/tmp/default'), '/tmp/default', 'empty folder fallback');
    assertEqual(resolveFolder('~/Videos', '/tmp/default'),
        GLib.build_filenamev([GLib.get_home_dir(), 'Videos']), 'home-relative folder');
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
    assertEqual(formatElapsed(0), '0:00', 'elapsed zero');
    assertEqual(formatElapsed(59), '0:59', 'elapsed seconds');
    assertEqual(formatElapsed(65), '1:05', 'elapsed minutes');
    assertEqual(formatElapsed(3661), '1:01:01', 'elapsed hours');
    assertEqual(audioModeLabel('none'), 'No audio', 'audio none label');
    assertEqual(audioModeLabel('system'), 'System audio', 'audio system label');
    assertEqual(audioModeLabel('both'), 'Microphone + system', 'audio both label');

    const record = buildPwRecordArgs({target: 'node-1', path: '/tmp/a.wav', channels: 7, gain: 4});
    assertEqual(record[0], 'pw-record', 'pw-record executable');
    assertEqual(record[1], '--target', 'target flag');
    assertEqual(record[2], 'node-1', 'target value');
    assertEqual(record[record.indexOf('--channels') + 1], '2', 'channels clamp');
    assertEqual(record[record.indexOf('--volume') + 1], '2', 'gain clamp');
    assertEqual(record.at(-1), '/tmp/a.wav', 'record output path');

    const mix = buildAudioMixArgs({micPath: '/tmp/mic.wav', systemPath: '/tmp/sys.wav',
        outputPath: '/tmp/mix.wav'});
    assertEqual(mix[0], 'gst-launch-1.0', 'mix executable');
    assert(mix.includes('audiomixer'), 'mix uses audiomixer');
    assert(mix.includes('location=/tmp/mic.wav'), 'mix uses microphone input');
    assert(mix.includes('location=/tmp/sys.wav'), 'mix uses system input');
    assertEqual(mix.at(-1), 'mix.', 'mix both branches into mixer');

    assertEqual(containerForVideo('/tmp/a.webm').mux, 'webmmux', 'webm mux');
    assertEqual(containerForVideo('/tmp/a.mp4').demux, 'qtdemux', 'mp4 demux');
    assertEqual(containerForVideo('/tmp/a.mkv').mux, 'matroskamux', 'mkv fallback');
    const mux = buildMuxArgs({videoPath: '/tmp/a.webm', audioPath: '/tmp/a.wav',
        finalPath: '/tmp/final.webm', bitrate: 999});
    assert(mux.includes('opusenc'), 'mux encodes Opus');
    assert(mux.includes('bitrate=192000'), 'mux clamps bitrate');
    assertEqual(mux.at(-1), 'mux.', 'mux audio pad');
    assert(isUsableArea({x: 0, y: 0, width: 8, height: 8}), 'minimum area accepted');
    assert(!isUsableArea({x: 0, y: 0, width: 7, height: 8}), 'small area rejected');
    assert(!isUsableArea(null), 'null area rejected');

    const dump = JSON.stringify([
        {id: 1, info: {props: {'media.class': 'Audio/Sink', 'node.name': 'sink-1',
            'node.description': 'Speakers', 'object.serial': 11}}},
        {id: 2, info: {props: {'media.class': 'Audio/Source', 'node.name': 'mic-1',
            'node.description': 'Microphone', 'object.serial': 12}}},
        {id: 3, info: {props: {'media.class': 'Stream/Output/Audio', 'node.name': 'app'}}},
        {id: 4, info: {props: {'media.class': 'Audio/Source', 'node.name': 'mic-1'}}},
    ]);
    const parsed = parsePwDump(dump);
    assertEqual(parsed.microphones.length, 1, 'one microphone parsed');
    assertEqual(parsed.outputs.length, 1, 'one output parsed');
    assertEqual(parsed.microphones[0].id, 'mic-1', 'microphone id');
    assertEqual(parsed.microphones[0].description, 'Microphone', 'microphone description');
    assertEqual(parsed.outputs[0].id, 'sink-1', 'output id');
    assertEqual(parsed.outputs[0].serial, 11, 'output serial');
    const broken = parsePwDump('{not json');
    assertEqual(broken.microphones.length, 0, 'invalid dump has no microphones');
    assertEqual(broken.outputs.length, 0, 'invalid dump has no outputs');

    print('capture tests OK');
}

try {
    main();
} catch (error) {
    printerr(error.message);
    printerr(error.stack ?? String(error));
    imports.system.exit(1);
}
