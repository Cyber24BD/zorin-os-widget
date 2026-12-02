import GLib from 'gi://GLib';

export const CAPTURE_AUDIO_MODES = Object.freeze(['none', 'microphone', 'system', 'both']);

export function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

export function sanitizePrefix(value, fallback = 'Capture') {
    const cleaned = String(value ?? '')
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^\.+/, '');
    return cleaned.slice(0, 80) || fallback;
}

export function defaultScreenshotFolder(picturesDir = null) {
    return GLib.build_filenamev([
        picturesDir || GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ||
            GLib.build_filenamev([GLib.get_home_dir(), 'Pictures']),
        'Screenshots',
    ]);
}

export function defaultRecordingFolder(videosDir = null) {
    return GLib.build_filenamev([
        videosDir || GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_VIDEOS) ||
            GLib.build_filenamev([GLib.get_home_dir(), 'Videos']),
        'Screencasts',
    ]);
}

export function resolveFolder(configured, fallback) {
    const value = String(configured ?? '').trim();
    if (value.length === 0)
        return fallback;
    if (value.startsWith('~/'))
        return GLib.build_filenamev([GLib.get_home_dir(), value.slice(2)]);
    return value;
}

export function timestampFor(date = GLib.DateTime.new_now_local()) {
    return date.format('%Y-%m-%d_%H-%M-%S') ?? 'capture';
}

export function uniquePath(folder, stem, extension, exists = path => GLib.file_test(path, GLib.FileTest.EXISTS)) {
    const suffix = extension.startsWith('.') ? extension : '.' + extension;
    const first = GLib.build_filenamev([folder, stem + suffix]);
    if (!exists(first))
        return first;
    for (let index = 2; index < 10000; index++) {
        const candidate = GLib.build_filenamev([folder, stem + '-' + index + suffix]);
        if (!exists(candidate))
            return candidate;
    }
    return GLib.build_filenamev([folder, stem + '-' + Date.now() + suffix]);
}

export function formatElapsed(totalSeconds) {
    const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;
    if (hours > 0)
        return hours + ':' + String(minutes).padStart(2, '0') + ':' + String(remainder).padStart(2, '0');
    return minutes + ':' + String(remainder).padStart(2, '0');
}

export function audioModeLabel(mode) {
    switch (mode) {
    case 'microphone':
        return 'Microphone';
    case 'system':
        return 'System audio';
    case 'both':
        return 'Microphone + system';
    default:
        return 'No audio';
    }
}

export function buildPwRecordArgs({target = '', path, channels = 2, gain = 1.0}) {
    const args = ['pw-record'];
    if (target)
        args.push('--target', target);
    args.push('--rate', '48000',
        '--channels', String(clamp(Math.round(channels), 1, 2)),
        '--format', 's16',
        '--volume', String(clamp(Number(gain) || 1, 0, 2)),
        path);
    return args;
}

export function buildAudioMixArgs({micPath, systemPath, outputPath}) {
    return [
        'gst-launch-1.0', '-e',
        'audiomixer', 'name=mix', '!',
        'audioconvert', '!', 'audioresample', '!', 'wavenc', '!',
        'filesink', 'location=' + outputPath,
        'filesrc', 'location=' + micPath, '!', 'wavparse', '!', 'audioconvert', '!', 'mix.',
        'filesrc', 'location=' + systemPath, '!', 'wavparse', '!', 'audioconvert', '!', 'mix.',
    ];
}

export function containerForVideo(videoPath) {
    const lower = String(videoPath).toLowerCase();
    if (lower.endsWith('.mp4')) {
        return {demux: 'qtdemux', mux: 'mp4mux', extension: '.mp4'};
    }
    if (lower.endsWith('.webm')) {
        return {demux: 'matroskademux', mux: 'webmmux', extension: '.webm'};
    }
    return {demux: 'matroskademux', mux: 'matroskamux', extension: '.mkv'};
}

export function buildMuxArgs({videoPath, audioPath, finalPath, bitrate = 96}) {
    const container = containerForVideo(videoPath);
    return [
        'gst-launch-1.0', '-e',
        'filesrc', 'location=' + videoPath, '!',
        container.demux, 'name=demux',
        'demux.video_0', '!', 'queue', '!',
        container.mux, 'name=mux', '!',
        'filesink', 'location=' + finalPath,
        'filesrc', 'location=' + audioPath, '!',
        'wavparse', '!', 'audioconvert', '!', 'audioresample', '!',
        'opusenc', 'bitrate=' + clamp(Math.round(bitrate), 32, 192) * 1000, '!',
        'mux.',
    ];
}

export function isUsableArea(area) {
    return Boolean(area && Number.isFinite(area.x) && Number.isFinite(area.y) &&
        Number.isFinite(area.width) && Number.isFinite(area.height) &&
        area.width >= 8 && area.height >= 8);
}
