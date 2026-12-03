import GLib from 'gi://GLib';

export function sanitizePrefix(value, fallback = 'Screenshot') {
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

export function isUsableArea(area) {
 return Boolean(area && Number.isFinite(area.x) && Number.isFinite(area.y) &&
 Number.isFinite(area.width) && Number.isFinite(area.height) &&
 area.width >= 8 && area.height >= 8);
}
