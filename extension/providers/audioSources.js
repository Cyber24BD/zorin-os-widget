import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const CACHE_TTL_MS = 15000;
let cache = null;
let cacheTime = 0;

function property(props, ...names) {
    for (const name of names) {
        const value = props?.[name];
        if (typeof value === 'string' && value.length > 0)
            return value;
    }
    return '';
}

export function parsePwDump(input) {
    let document = input;
    if (typeof input === 'string') {
        try {
            document = JSON.parse(input);
        } catch (error) {
            return {microphones: [], outputs: []};
        }
    }

    const microphones = [];
    const outputs = [];
    const seen = new Set();
    if (!Array.isArray(document))
        return {microphones, outputs};

    for (const node of document) {
        const props = node?.info?.props;
        if (!props || typeof props !== 'object')
            continue;
        const mediaClass = String(props['media.class'] ?? '');
        const isSource = mediaClass.startsWith('Audio/Source');
        const isSink = mediaClass.startsWith('Audio/Sink');
        if (!isSource && !isSink)
            continue;

        const name = property(props, 'node.name', 'object.path');
        if (!name || seen.has(mediaClass + ':' + name))
            continue;
        seen.add(mediaClass + ':' + name);

        const description = property(props, 'node.description', 'node.nick',
            'device.description', 'object.description') || name;
        const entry = {
            id: name,
            name,
            description,
            serial: Number(node?.info?.props?.['object.serial'] ?? node?.id ?? 0),
            kind: isSource ? 'microphone' : 'output',
        };
        if (isSource)
            microphones.push(entry);
        else
            outputs.push(entry);
    }

    return {microphones, outputs};
}

function runPwDump() {
    return new Promise((resolve, reject) => {
        const executable = GLib.find_program_in_path('pw-dump');
        if (!executable) {
            reject(new Error('pw-dump is not available'));
            return;
        }
        let process;
        try {
            process = Gio.Subprocess.new([executable],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            process.communicate_utf8_async(null, null, (proc, result) => {
                try {
                    const [, stdout] = proc.communicate_utf8_finish(result);
                    resolve(stdout ?? '');
                } catch (error) {
                    reject(error);
                }
            });
        } catch (error) {
            reject(error);
        }
    });
}

export async function listAudioSources({refresh = false, runner = runPwDump} = {}) {
    const now = GLib.get_monotonic_time() / 1000;
    if (!refresh && cache && now - cacheTime < CACHE_TTL_MS)
        return cache;
    try {
        const output = await runner();
        cache = parsePwDump(output);
        cacheTime = now;
        return cache;
    } catch (error) {
        cache = {microphones: [], outputs: [], error: error.message};
        cacheTime = now;
        return cache;
    }
}

export function clearAudioSourceCache() {
    cache = null;
    cacheTime = 0;
}
