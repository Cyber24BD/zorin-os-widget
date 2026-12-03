import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {
 defaultScreenshotFolder,
 isUsableArea,
 resolveFolder,
 sanitizePrefix,
 timestampFor,
 uniquePath,
} from './captureUtils.js';

function sleep(milliseconds) {
 const delay = Math.max(0, Math.round(milliseconds));
 return new Promise(resolve => {
 GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
 resolve();
 return GLib.SOURCE_REMOVE;
 });
 });
}

function ensureFolder(path) {
 try {
 Gio.File.new_for_path(path).make_directory_with_parents(null);
 } catch (error) {
 if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
 throw error;
 }
}

function deleteFile(path) {
 if (!path)
 return;
 try {
 Gio.File.new_for_path(path).delete(null);
 } catch (error) {
 // A missing temporary file is not worth surfacing.
 }
}

function screenshotFinish(shooter, method, result) {
 const finish = method + '_finish';
 if (typeof shooter[finish] !== 'function')
 return true;
 const value = shooter[finish](result);
 if (Array.isArray(value))
 return value.length === 0 || value[0] !== false;
 return value !== false;
}

export class CaptureService {
 constructor({
 settings,
 diagnostics = null,
 notify = null,
 onOpenPreferences = null,
 areaSelector = null,
 onBeforeScreenshot = null,
 }) {
 this._settings = settings;
 this._diagnostics = diagnostics;
 this._notify = notify ?? (() => {});
 this._onOpenPreferences = onOpenPreferences;
 this._areaSelector = areaSelector;
 this._onBeforeScreenshot = onBeforeScreenshot;
 this._listeners = new Set();
 this._chromeHiders = new Set();
 this._destroyed = false;
 this._operationToken = 0;
 this._chromeHidden = false;

 this._state = {
 status: 'idle',
 kind: null,
 countdown: 0,
 lastCapture: null,
 error: null,
 };
 }

 get state() {
 return { ...this._state };
 }

 get active() {
 return this._state.status !== 'idle';
 }

 connect(callback) {
 if (typeof callback !== 'function')
 return () => {};
 this._listeners.add(callback);
 callback(this.state);
 return () => this._listeners.delete(callback);
 }

 registerChromeHider(callback) {
 if (typeof callback !== 'function')
 return () => {};
 this._chromeHiders.add(callback);
 return () => this._chromeHiders.delete(callback);
 }

 setAreaSelector(selector) {
 this._areaSelector = selector;
 }

 setOnBeforeScreenshot(callback) {
 this._onBeforeScreenshot = callback;
 }

 getFolders() {
 return {
 screenshots: resolveFolder(this._settings.captureScreenshotFolder,
 defaultScreenshotFolder()),
 };
 }

 getOption(key) {
 return this._settings?.[key] ?? null;
 }

 setOption(key, value) {
 return this._settings.set(key, value);
 }

 openScreenshotFolder() {
 this._openFolder(this.getFolders().screenshots);
 }

 openPreferences() {
 if (this._onOpenPreferences)
 this._onOpenPreferences();
 }

 async captureScreenshot(mode = 'screen') {
 if (this._state.status !== 'idle')
 return false;
 const token = ++this._operationToken;
 let area = null;
 if (mode === 'area') {
 area = await this._selectArea();
 if (token !== this._operationToken || this._destroyed)
 return false;
 if (!area) {
 this._setIdle();
 return false;
 }
 this._state.status = 'idle';
 this._state.kind = null;
 this._emit();
 }

 const settings = this._settings.captureSettings();
 if (settings.screenshotDelay > 0) {
 const completed = await this._runCountdown(settings.screenshotDelay, token);
 if (!completed)
 return false;
 }
 if (token !== this._operationToken || this._destroyed)
 return false;
 return this._takeScreenshot(mode, area, settings, token);
 }

 async captureScreenshotArea() {
 return this.captureScreenshot('area');
 }

 async captureScreenshotWindow() {
 return this.captureScreenshot('window');
 }

 cancelPending() {
 if (this._state.status === 'countdown' || this._state.status === 'selecting') {
 this._operationToken++;
 this._areaSelector?.cancel?.();
 this._setIdle();
 return true;
 }
 return false;
 }

 destroy() {
 if (this._destroyed)
 return;
 this._destroyed = true;
 this._operationToken++;
 this._areaSelector?.cancel?.();
 this._listeners.clear();
 this._chromeHiders.clear();
 this._chromeHidden = false;
 }

 _setIdle() {
 this._state.status = 'idle';
 this._state.kind = null;
 this._state.countdown = 0;
 this._emit();
 }

 async _selectArea() {
 if (!this._areaSelector) {
 this._state.status = 'idle';
 this._state.error = 'Area selection is not available';
 this._emit();
 return null;
 }
 this._state.status = 'selecting';
 this._state.kind = 'area';
 this._state.error = null;
 this._emit();
 try {
 return await this._areaSelector.selectArea();
 } catch (error) {
 this._diagnostics?.warn('capture', 'area selection failed: ' + error.message);
 return null;
 }
 }

 async _runCountdown(seconds, token) {
 this._state.status = 'countdown';
 this._state.kind = 'screenshot';
 this._state.error = null;
 for (let remaining = seconds; remaining > 0; remaining--) {
 if (token !== this._operationToken || this._destroyed)
 return false;
 this._state.countdown = remaining;
 this._emit();
 await sleep(1000);
 }
 if (token !== this._operationToken || this._destroyed)
 return false;
 this._state.countdown = 0;
 return true;
 }

 async _takeScreenshot(mode, area, settings, token) {
 this._state.status = 'capturing';
 this._state.kind = 'screenshot';
 this._emit();

 let path = null;
 try {
 const folder = resolveFolder(settings.screenshotFolder, defaultScreenshotFolder());
 ensureFolder(folder);
 const prefix = sanitizePrefix(settings.screenshotPrefix, 'Screenshot');
 path = uniquePath(folder, prefix + '_' + timestampFor(), '.png');
 await this._hideChrome();
 this._onBeforeScreenshot?.();
 await sleep(120);
 if (token !== this._operationToken || this._destroyed)
 return false;
 await this._captureToPath(mode, area, path, settings.screenshotCursor);
 this._state.lastCapture = {path, type: 'screenshot', at: Date.now()};
 this._state.error = null;
 if (settings.screenshotCopy)
 this._copyToClipboard(path);
 this._notify('Screenshot saved', path);
 return true;
 } catch (error) {
 this._diagnostics?.error('capture', 'screenshot failed', error);
 this._state.error = this._errorMessage(error);
 deleteFile(path);
 this._notify('Screenshot failed', this._state.error);
 return false;
 } finally {
 await this._showChrome();
 this._setIdle();
 }
 }

 async _captureToPath(mode, area, path, includeCursor) {
 const file = Gio.File.new_for_path(path);
 let stream;
 try {
 stream = file.replace(null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
 } catch (error) {
 throw new Error('Could not write to ' + path + ': ' + error.message);
 }

 const shooter = new Shell.Screenshot();
 try {
 await new Promise((resolve, reject) => {
 let methodName;
 const callback = (object, result) => {
 try {
 if (!screenshotFinish(object, methodName, result))
 reject(new Error('The screenshot backend returned no image'));
 else
 resolve();
 } catch (error) {
 reject(error);
 } finally {
 try {
 stream.close(null);
 } catch (error) {
 // The backend may already have closed the stream.
 }
 }
 };
 if (mode === 'window') {
 methodName = 'screenshot_window';
 shooter.screenshot_window(true, includeCursor, stream, callback);
 } else if (mode === 'area') {
 if (!isUsableArea(area))
 throw new Error('The selected area is too small');
 methodName = 'screenshot_area';
 const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
 shooter.screenshot_area(
 Math.round(area.x * scale),
 Math.round(area.y * scale),
 Math.round(area.width * scale),
 Math.round(area.height * scale),
 stream,
 callback);
 } else {
 methodName = 'screenshot';
 shooter.screenshot(includeCursor, stream, callback);
 }
 });
 if (!file.query_exists(null))
 throw new Error('The screenshot was not written');
 } catch (error) {
 try {
 stream.close(null);
 } catch (closeError) {
 // Ignore double-close during error cleanup.
 }
 throw error;
 }
 }

 async _hideChrome() {
 if (this._chromeHidden)
 return;
 this._chromeHidden = true;
 for (const callback of [...this._chromeHiders]) {
 try {
 callback(true);
 } catch (error) {
 this._diagnostics?.warn('capture', 'chrome hider failed: ' + error.message);
 }
 }
 }

 async _showChrome() {
 if (!this._chromeHidden)
 return;
 this._chromeHidden = false;
 for (const callback of [...this._chromeHiders]) {
 try {
 callback(false);
 } catch (error) {
 this._diagnostics?.warn('capture', 'chrome restore failed: ' + error.message);
 }
 }
 }

 _copyToClipboard(path) {
 try {
 const [ok, contents] = Gio.File.new_for_path(path).load_contents(null);
 if (!ok)
 return;
 St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD,
 'image/png', contents);
 } catch (error) {
 this._diagnostics?.warn('capture', 'could not copy screenshot: ' + error.message);
 }
 }

 _openFolder(folder) {
 try {
 ensureFolder(folder);
 Gio.AppInfo.launch_default_for_uri(Gio.File.new_for_path(folder).get_uri(), null);
 } catch (error) {
 this._notify('Could not open folder', this._errorMessage(error));
 }
 }

 _errorMessage(error) {
 return String(error?.message ?? error ?? 'Unknown capture error')
 .replace(/\s+/g, ' ')
 .slice(0, 240);
 }

 _emit() {
 const snapshot = this.state;
 for (const callback of [...this._listeners]) {
 try {
 callback(snapshot);
 } catch (error) {
 this._diagnostics?.error('capture', 'capture listener failed', error);
 }
 }
 }
}
