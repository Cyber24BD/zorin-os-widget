import Gio from 'gi://Gio';
import System from 'system';

const roots = System.programArgs.length > 0 ? System.programArgs : ['.'];
const files = [];

function collect(file) {
    const info = file.query_info('standard::type', Gio.FileQueryInfoFlags.NONE, null);
    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
        const enumerator = file.enumerate_children('standard::type,standard::name',
            Gio.FileQueryInfoFlags.NONE, null);
        let child;
        while ((child = enumerator.next_file(null)) !== null) {
            const name = child.get_name();
            if (name === '.git' || name === 'node_modules')
                continue;
            collect(file.get_child(name));
        }
        enumerator.close(null);
        return;
    }
    if (info.get_file_type() === Gio.FileType.REGULAR && file.get_basename().endsWith('.js'))
        files.push(file);
}

for (const root of roots)
    collect(Gio.File.new_for_path(root));

files.sort((a, b) => a.get_path().localeCompare(b.get_path()));
let failures = 0;
for (const file of files) {
    try {
        const [, contents] = file.load_contents(null);
        const source = new TextDecoder('utf-8').decode(contents);
        Reflect.parse(source, { target: 'module', filename: file.get_path() });
    } catch (error) {
        failures++;
        printerr(file.get_path() + ': ' + error.message);
    }
}

if (failures > 0)
    System.exit(1);
print('syntax OK: ' + files.length + ' modules');
