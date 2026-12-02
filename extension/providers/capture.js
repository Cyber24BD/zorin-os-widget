import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {listAudioSources} from './audioSources.js';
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
} from './captureUtils.js';

const SCREENCAST_BUS = 'org.gnome.Shell';
const SCREENCAST_PATH = '/org/gnome/Shell/Screencast';
const SCREENCAST_IFACE = 'org.gnome.Shell.Screencast';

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

function moveFile(source, destination) {
    if (source === destination)
        return true;
    try {
        GLib.rename(source, destination);
        return true;
    } catch (error) {
        return false;
    }
}

function runCommand(args) {
    return new Promise((resolve, reject) => {
        let process;
        try {
            process = Gio.Subprocess.new(args,
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_PIPE);
        } catch (error) {
            reject(error);
            return;
        }
        process.communicate_utf8_async(null, null, (proc, result) => {
            let stderr = '';
            try {
                const [, errorText] = proc.communicate_utf8_finish(result);
                stderr = errorText ?? '';
            } catch (error) {
                reject(error);
                return;
            }
            if (!proc.get_successful()) {
                reject(new Error(stderr.trim() || 'Command failed with status ' + proc.get_exit_status()));
                return;
            }
            resolve();
        });
    });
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

        this._state = {
            status: 'idle',
            kind: null,
            countdown: 0,
            elapsedSeconds: 0,
            audioMode: settings?.captureAudioMode ?? 'none',
            audioLabel: audioModeLabel(settings?.captureAudioMode ?? 'none'),
            lastCapture: null,
            error: null,
            audioError: null,
        };

        this._settingsUnsubscribe = settings?.connect?.(key => {
            if (key === 'capture-audio-mode') {
                this._state.audioMode = settings.captureAudioMode;
                this._state.audioLabel = audioModeLabel(settings.captureAudioMode);
                this._emit();
            }
        }) ?? null;

        this._screencastErrorId = Gio.DBus.session.signal_subscribe(
            SCREENCAST_BUS, SCREENCAST_IFACE, 'Error', SCREENCAST_PATH, null,
            Gio.DBusSignalFlags.NONE, (_connection, _sender, _path, _iface, _signal, parameters) => {
                if (this._destroyed || !this._recording)
                    return;
                let message = 'The screen recorder stopped unexpectedly';
                try {
                    const values = parameters.deep_unpack();
                    if (values[1])
                        message = String(values[1]);
                } catch (error) {
                    // Keep the generic message if the signal payload is unexpected.
                }
                this._state.error = message;
                this._notify('Recording error', message);
                this.stopRecording().catch(() => {});
            });

        this._operationToken = 0;
        this._recording = null;
        this._recordingTimer = 0;
        this._startedAt = 0;
        this._maxDurationTimer = 0;
        this._stopping = false;
        this._screencastActive = false;
        this._chromeHidden = false;
    }

    get state() {
        return { ...this._state };
    }

    get active() {
        return this._state.status !== 'idle';
    }

    get recording() {
        return Boolean(this._recording);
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
            recordings: resolveFolder(this._settings.captureRecordingFolder,
                defaultRecordingFolder()),
        };
    }

    getAudioMode() {
        return this._settings.captureAudioMode;
    }

    getAudioLabel() {
        return audioModeLabel(this._settings.captureAudioMode);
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

    openRecordingFolder() {
        this._openFolder(this.getFolders().recordings);
    }

    openPreferences() {
        if (this._onOpenPreferences)
            this._onOpenPreferences();
    }

    async listAudioSources(refresh = true) {
        return listAudioSources({refresh});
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
            const completed = await this._runCountdown(settings.screenshotDelay,
                'screenshot', token);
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

    async startRecording() {
        return this._requestRecording(null);
    }

    async startRecordingArea() {
        if (this._state.status !== 'idle')
            return false;
        const token = ++this._operationToken;
        const area = await this._selectArea();
        if (token !== this._operationToken || this._destroyed)
            return false;
        if (!area) {
            this._setIdle();
            return false;
        }
        this._state.status = 'idle';
        this._state.kind = null;
        this._emit();
        return this._requestRecording(area, token);
    }

    async _requestRecording(area = null, existingToken = null) {
        if (this._state.status !== 'idle')
            return false;
        const token = existingToken ?? ++this._operationToken;
        const settings = this._settings.captureSettings();
        if (settings.recordingCountdown > 0) {
            const completed = await this._runCountdown(settings.recordingCountdown,
                'recording', token);
            if (!completed)
                return false;
        }
        if (token !== this._operationToken || this._destroyed)
            return false;
        return this._startRecordingNow(area, settings, token);
    }

    async toggleRecording() {
        if (this._state.status === 'recording' || this._state.status === 'processing')
            return this.stopRecording();
        if (this._state.status === 'countdown' && this._state.kind === 'recording')
            return this.cancelPending();
        return this.startRecording();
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

    async stopRecording() {
        if (!this._recording || this._stopping)
            return false;
        this._stopping = true;
        const recording = this._recording;
        this._state.status = 'processing';
        this._state.error = null;
        this._emit();

        this._stopTicker();
        try {
            await Promise.allSettled([
                this._stopScreencast(),
                this._stopAudio(recording),
            ]);
            await this._finalizeRecording(recording);
        } catch (error) {
            this._diagnostics?.error('capture', 'could not finalize recording', error);
            this._state.error = this._errorMessage(error);
            this._notify('Recording error', this._state.error);
            this._recoverVideo(recording);
        } finally {
            this._cleanupRecording(recording);
            this._recording = null;
            this._screencastActive = false;
            this._stopping = false;
            this._setIdle();
        }
        return true;
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._settingsUnsubscribe?.();
        this._settingsUnsubscribe = null;
        if (this._screencastErrorId) {
            Gio.DBus.session.signal_unsubscribe(this._screencastErrorId);
            this._screencastErrorId = 0;
        }
        this._operationToken++;
        this._stopTicker();
        this._areaSelector?.cancel?.();
        this._stopAudioSync();
        if (this._screencastActive) {
            try {
                Gio.DBus.session.call_sync(SCREENCAST_BUS, SCREENCAST_PATH,
                    SCREENCAST_IFACE, 'StopScreencast', null, null,
                    Gio.DBusCallFlags.NONE, 2000, null);
            } catch (error) {
                // The Shell may already be shutting down.
            }
        }
        this._screencastActive = false;
        this._recording = null;
        this._listeners.clear();
        this._chromeHiders.clear();
    }

    _setIdle() {
        this._state.status = 'idle';
        this._state.kind = null;
        this._state.countdown = 0;
        this._state.elapsedSeconds = 0;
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

    async _runCountdown(seconds, kind, token) {
        this._state.status = 'countdown';
        this._state.kind = kind;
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
            if (!this._stopping && this._state.status !== 'recording')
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

    async _startRecordingNow(area, settings, token) {
        const folder = resolveFolder(settings.recordingFolder, defaultRecordingFolder());
        ensureFolder(folder);
        const prefix = sanitizePrefix(settings.recordingPrefix, 'Recording');
        const base = this._uniqueRecordingBase(folder, prefix);
        const stem = base + '.raw';
        const options = {
            'draw-cursor': GLib.Variant.new_boolean(settings.recordingCursor),
            'framerate': GLib.Variant.new_int32(settings.recordingFps),
        };

        this._state.status = 'capturing';
        this._state.kind = 'recording';
        this._state.error = null;
        this._state.audioMode = settings.audioMode;
        this._state.audioLabel = audioModeLabel(settings.audioMode);
        this._emit();

        let videoPath = null;
        try {
            const result = area
                ? await this._dbusCall('ScreencastArea', new GLib.Variant('(iiiisa{sv})', [
                    Math.round(area.x), Math.round(area.y),
                    Math.round(area.width), Math.round(area.height),
                    stem, options,
                ]))
                : await this._dbusCall('Screencast', new GLib.Variant('(sa{sv})', [
                    stem, options,
                ]));
            if (!result?.[0] || !result[1])
                throw new Error('The screen recorder did not start');
            videoPath = result[1];
            this._screencastActive = true;

            if (token !== this._operationToken || this._destroyed) {
                await this._stopScreencast();
                deleteFile(videoPath);
                this._setIdle();
                return false;
            }

            const recording = {
                base,
                folder,
                videoPath,
                area,
                audio: null,
                audioError: null,
            };
            this._recording = recording;
            this._recording.audio = await this._startAudio(settings, base, recording);
            if (recording.audioError)
                this._state.audioError = recording.audioError;
            else
                this._state.audioError = null;

            this._startedAt = Date.now();
            this._state.status = 'recording';
            this._state.kind = 'recording';
            this._state.elapsedSeconds = 0;
            this._emit();
            this._startTicker(settings.recordingMaxDuration);
            return true;
        } catch (error) {
            this._diagnostics?.error('capture', 'recording failed to start', error);
            this._state.error = this._errorMessage(error);
            this._notify('Recording failed', this._state.error);
            await this._stopScreencast();
            if (videoPath)
                deleteFile(videoPath);
            this._recording = null;
            this._screencastActive = false;
            this._setIdle();
            return false;
        }
    }

    _uniqueRecordingBase(folder, prefix) {
        const stem = sanitizePrefix(prefix, 'Recording') + '_' + timestampFor();
        let base = GLib.build_filenamev([folder, stem]);
        let index = 2;
        while (GLib.file_test(base + '.raw.webm', GLib.FileTest.EXISTS) ||
               GLib.file_test(base + '.raw.mp4', GLib.FileTest.EXISTS) ||
               GLib.file_test(base + '.webm', GLib.FileTest.EXISTS) ||
               GLib.file_test(base + '.mp4', GLib.FileTest.EXISTS)) {
            base = GLib.build_filenamev([folder, stem + '-' + index]);
            index++;
        }
        return base;
    }

    async _startAudio(settings, base, recording) {
        if (settings.audioMode === 'none')
            return null;
        const sources = await listAudioSources({refresh: true});
        const mic = sources.microphones.find(source => source.id === settings.audioDevice) ||
            (sources.microphones[0] ?? null);
        const system = sources.outputs.find(source => source.id === settings.audioSystemDevice) ||
            (sources.outputs[0] ?? null);

        const targets = [];
        const problems = [];
        if (settings.audioMode === 'microphone' || settings.audioMode === 'both') {
            if (mic)
                targets.push({kind: 'microphone', target: mic.id, path: base + '-mic.wav'});
            else
                problems.push('No microphone was found.');
        }
        if (settings.audioMode === 'system' || settings.audioMode === 'both') {
            if (system)
                targets.push({kind: 'system', target: system.id, path: base + '-system.wav'});
            else
                problems.push('No output device was found for system audio.');
        }
        if (problems.length > 0) {
            recording.audioError = problems.join(' ') +
                (targets.length > 0 ? ' Recording the available audio only.' : ' The recording is video only.');
            this._notify('Audio input unavailable', recording.audioError);
        }
        return this._startAudioTargets(targets, settings, recording);
    }

    async _startAudioTargets(targets, settings, recording) {
        if (targets.length === 0)
            return null;
        const started = [];
        try {
            for (const target of targets) {
                const args = buildPwRecordArgs({
                    target: target.target,
                    path: target.path,
                    channels: settings.audioChannels,
                    gain: settings.audioGain,
                });
                const process = Gio.Subprocess.new(args,
                    Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
                const entry = { ...target, process };
                started.push(entry);
                await sleep(260);
                if (process.get_if_exited()) {
                    throw new Error('Audio input ' + target.kind + ' stopped immediately');
                }
            }
            return {
                mic: started.find(item => item.kind === 'microphone') ?? null,
                system: started.find(item => item.kind === 'system') ?? null,
            };
        } catch (error) {
            for (const item of started) {
                try {
                    if (!item.process.get_if_exited())
                        item.process.send_signal(2);
                } catch (signalError) {
                    // Best-effort cleanup of a failed input.
                }
                deleteFile(item.path);
            }
            recording.audioError = this._errorMessage(error) +
                ' The recording continues without audio.';
            this._notify('Audio unavailable', recording.audioError);
            return null;
        }
    }

    async _stopAudio(recording) {
        const audio = recording.audio;
        if (!audio)
            return;
        const entries = [audio.mic, audio.system].filter(Boolean);
        for (const entry of entries) {
            const process = entry.process;
            try {
                if (!process.get_if_exited())
                    process.send_signal(2);
            } catch (error) {
                // It may have exited between the check and the signal.
            }
        }
        for (const entry of entries) {
            for (let attempt = 0; attempt < 40; attempt++) {
                if (entry.process.get_if_exited())
                    break;
                await sleep(50);
            }
            if (!entry.process.get_if_exited()) {
                try {
                    entry.process.force_exit();
                } catch (error) {
                    // Ignore a process that has already gone away.
                }
            }
        }
    }

    _stopAudioSync() {
        const recording = this._recording;
        if (!recording?.audio)
            return;
        for (const entry of [recording.audio.mic, recording.audio.system].filter(Boolean)) {
            try {
                if (!entry.process.get_if_exited())
                    entry.process.send_signal(2);
            } catch (error) {
                // Best effort during extension shutdown.
            }
        }
    }

    async _finalizeRecording(recording) {
        const audio = recording.audio;
        if (!audio) {
            const extension = containerForVideo(recording.videoPath).extension;
            const finalPath = await this._recordingFinalPath(recording, extension);
            if (!moveFile(recording.videoPath, finalPath))
                throw new Error('Could not move the recording to ' + finalPath);
            recording.finalPath = finalPath;
            this._state.lastCapture = {path: finalPath, type: 'recording', at: Date.now()};
            this._notify('Recording saved', finalPath);
            return;
        }

        const audioPath = await this._prepareAudioTrack(recording);
        const extension = containerForVideo(recording.videoPath).extension;
        const finalPath = await this._recordingFinalPath(recording, extension);
        try {
            await runCommand(buildMuxArgs({
                videoPath: recording.videoPath,
                audioPath,
                finalPath,
                bitrate: this._settings.captureAudioBitrate,
            }));
            deleteFile(recording.videoPath);
            deleteFile(audioPath);
            recording.finalPath = finalPath;
            this._state.lastCapture = {path: finalPath, type: 'recording', at: Date.now()};
            this._notify('Recording saved', finalPath);
        } catch (error) {
            throw new Error('Video was saved without audio: ' + this._errorMessage(error));
        }
    }

    async _prepareAudioTrack(recording) {
        const audio = recording.audio;
        const mic = audio.mic;
        const system = audio.system;
        if (mic && system) {
            const mixed = recording.base + '-mixed.wav';
            await runCommand(buildAudioMixArgs({
                micPath: mic.path,
                systemPath: system.path,
                outputPath: mixed,
            }));
            deleteFile(mic.path);
            deleteFile(system.path);
            return mixed;
        }
        return mic?.path ?? system?.path;
    }

    async _recordingFinalPath(recording, extension) {
        const preferred = recording.base + extension;
        if (!GLib.file_test(preferred, GLib.FileTest.EXISTS))
            return preferred;
        return uniquePath(recording.folder,
            GLib.path_get_basename(recording.base) + '-audio', extension);
    }

    _recoverVideo(recording) {
        if (!recording?.videoPath)
            return;
        try {
            const extension = containerForVideo(recording.videoPath).extension;
            const finalPath = recording.base + extension;
            if (moveFile(recording.videoPath, finalPath)) {
                this._state.lastCapture = {path: finalPath, type: 'recording', at: Date.now()};
                this._notify('Video saved without audio', finalPath);
            }
        } catch (error) {
            // The error path should not mask the original failure.
        }
    }

    _cleanupRecording(recording) {
        if (!recording)
            return;
        deleteFile(recording.base + '-mic.wav');
        deleteFile(recording.base + '-system.wav');
        deleteFile(recording.base + '-mixed.wav');
        if (recording.finalPath)
            deleteFile(recording.videoPath);
    }

    _startTicker(maxDuration) {
        this._stopTicker();
        this._recordingTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            if (this._destroyed || this._state.status !== 'recording') {
                this._recordingTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._state.elapsedSeconds = Math.floor((Date.now() - this._startedAt) / 1000);
            this._emit();
            if (maxDuration > 0 && this._state.elapsedSeconds >= maxDuration) {
                this._recordingTimer = 0;
                this._maxDurationTimer = 0;
                this.stopRecording();
                return GLib.SOURCE_REMOVE;
            }
            return GLib.CONTINUE;
        });
        if (maxDuration > 0) {
            this._maxDurationTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
                maxDuration + 1, () => {
                    this._maxDurationTimer = 0;
                    if (this._state.status === 'recording')
                        this.stopRecording();
                    return GLib.SOURCE_REMOVE;
                });
        }
    }

    _stopTicker() {
        if (this._recordingTimer) {
            GLib.source_remove(this._recordingTimer);
            this._recordingTimer = 0;
        }
        if (this._maxDurationTimer) {
            GLib.source_remove(this._maxDurationTimer);
            this._maxDurationTimer = 0;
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

    _dbusCall(method, parameters) {
        return new Promise((resolve, reject) => {
            Gio.DBus.session.call(SCREENCAST_BUS, SCREENCAST_PATH, SCREENCAST_IFACE,
                method, parameters, null, Gio.DBusCallFlags.NONE, 15000, null,
                (connection, result) => {
                    try {
                        resolve(connection.call_finish(result).deep_unpack());
                    } catch (error) {
                        reject(error);
                    }
                });
        });
    }

    async _stopScreencast() {
        if (!this._screencastActive)
            return;
        try {
            await this._dbusCall('StopScreencast', null);
        } catch (error) {
            this._diagnostics?.warn('capture',
                'screen recorder stop returned an error: ' + error.message);
        }
        this._screencastActive = false;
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
