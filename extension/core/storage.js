import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

const APP_DIR = 'zorin-desktop-widgets';

function isNotFound(error) {
    try {
        return error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND);
    } catch (e) {
        return false;
    }
}

function readText(file, cancellable) {
    return new Promise((resolve, reject) => {
        file.load_contents_async(cancellable, (source, result) => {
            try {
                const [ok, bytes] = source.load_contents_finish(result);
                if (!ok)
                    throw new Error('file read returned false');
                resolve(new TextDecoder().decode(bytes));
            } catch (error) {
                reject(error);
            }
        });
    });
}

function replaceContents(file, bytes, cancellable) {
    return new Promise((resolve, reject) => {
        file.replace_contents_async(
            bytes,
            null,
            false,
            Gio.FileCreateFlags.REPLACE_DESTINATION,
            cancellable,
            (source, result) => {
                try {
                    source.replace_contents_finish(result);
                    resolve();
                } catch (error) {
                    reject(error);
                }
            });
    });
}

function copyFile(source, destination, cancellable) {
    return new Promise((resolve, reject) => {
        source.copy_async(
            destination,
            Gio.FileCopyFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            null,
            (file, result) => {
                try {
                    file.copy_finish(result);
                    resolve();
                } catch (error) {
                    reject(error);
                }
            });
    });
}

function timestamp() {
    return new Date().toISOString().replace(/[:.]/g, '-');
}

export class StateStore {
    constructor({ diagnostics }) {
        this._diagnostics = diagnostics;
        this._directory = GLib.build_filenamev([GLib.get_user_data_dir(), APP_DIR]);
        this._loadCancellable = new Gio.Cancellable();
        this._writeChains = new Map();
    }

    path(name) {
        return GLib.build_filenamev([this._directory, name]);
    }

    async load(name, { defaults, version, validate, migrate = null }) {
        const file = Gio.File.new_for_path(this.path(name));
        let text;
        try {
            text = await readText(file, this._loadCancellable);
        } catch (error) {
            if (isNotFound(error))
                return { data: defaults(), status: 'missing' };
            throw error;
        }

        try {
            let parsed = JSON.parse(text);
            if (!parsed || typeof parsed !== 'object')
                throw new Error('document root is not an object');
            let migrated = false;
            if (parsed.version !== version) {
                if (typeof migrate !== 'function')
                    throw new Error('unsupported document version ' + parsed.version);
                await this._copyBeside(file, 'pre-migration');
                parsed = migrate(parsed);
                if (!parsed || parsed.version !== version)
                    throw new Error('migration did not produce version ' + version);
                migrated = true;
            }
            return { data: validate(parsed), status: migrated ? 'migrated' : 'ok' };
        } catch (error) {
            const quarantine = await this._quarantine(file).catch(copyError => {
                this._diagnostics.warn('storage', 'could not quarantine ' + name + ': ' + copyError.message);
                return null;
            });
            this._diagnostics.error('storage', 'invalid ' + name + (quarantine ? '; copied to ' + quarantine : ''), error);
            return { data: defaults(), status: 'recovered', error };
        }
    }

    save(name, data) {
        const previous = this._writeChains.get(name) ?? Promise.resolve();
        const next = previous.catch(() => {}).then(() => this._saveNow(name, data));
        this._writeChains.set(name, next);
        return next;
    }

    async _saveNow(name, data) {
        GLib.mkdir_with_parents(this._directory, 0o700);
        const file = Gio.File.new_for_path(this.path(name));
        const bytes = new TextEncoder().encode(JSON.stringify(data, null, 2) + '\n');
        await replaceContents(file, bytes, null);
        try {
            file.set_attribute_uint32('unix::mode', 0o600, Gio.FileQueryInfoFlags.NONE, null);
        } catch (error) {
            this._diagnostics.warn('storage', 'could not set permissions on ' + name + ': ' + error.message);
        }
    }

    async _quarantine(file) {
        return this._copyBeside(file, 'invalid');
    }

    async _copyBeside(file, label) {
        const sourcePath = file.get_path();
        const base = sourcePath.replace(/\.json$/, '');
        const destination = Gio.File.new_for_path(
            base + '.' + label + '-' + timestamp() + '-' + GLib.uuid_string_random().slice(0, 8) + '.json');
        await copyFile(file, destination, this._loadCancellable);
        try {
            destination.set_attribute_uint32('unix::mode', 0o600, Gio.FileQueryInfoFlags.NONE, null);
        } catch (error) {
            this._diagnostics.warn('storage', 'could not set permissions on quarantined copy: ' + error.message);
        }
        return destination.get_path();
    }

    destroy() {
        this._loadCancellable.cancel();
    }
}
