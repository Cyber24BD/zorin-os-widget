import {
    addEntry,
    filterEntries,
    lineSummary,
    normalizeMaxEntries,
    normalizeText,
    parseHistory,
    previewText,
    relativeTime,
    removeEntry,
    serializeHistory,
    updateEntry,
    CLIPBOARD_LIMITS,
} from '../extension/core/clipboardModel.js';

let failures = 0;
function check(name, condition) {
    if (!condition) {
        failures++;
        print('FAIL: ' + name);
    }
}

check('normalizes normal text', normalizeText('hello') === 'hello');
check('keeps surrounding whitespace', normalizeText('  hello  ') === '  hello  ');
check('rejects empty text', normalizeText('') === null);
check('rejects whitespace-only text', normalizeText(' \n\t ') === null);
check('rejects non-text', normalizeText(42) === null);
check('rejects oversized text', normalizeText('x'.repeat(CLIPBOARD_LIMITS.MAX_TEXT_LENGTH + 1)) === null);
check('clamps entry limits', normalizeMaxEntries(1) === 5 &&
    normalizeMaxEntries(1000) === 100 && normalizeMaxEntries(24.6) === 25);

const first = addEntry([], 'one', { now: 1000, maxEntries: 3 });
check('adds a new entry', first.length === 1 && first[0].text === 'one' &&
    first[0].copiedAt === 1000);
const duplicate = addEntry(first, 'one', { now: 2000, maxEntries: 3 });
check('deduplicates and refreshes recency', duplicate.length === 1 &&
    duplicate[0].copiedAt === 2000);
const limited = addEntry(addEntry(addEntry([], 'a', { now: 1, maxEntries: 5 }),
    'b', { now: 2, maxEntries: 5 }), 'c', { now: 3, maxEntries: 5 });
check('keeps newest first', limited.map(entry => entry.text).join('') === 'cba');
let overflow = limited;
for (const [text, now] of [['d', 4], ['e', 5], ['f', 6]])
    overflow = addEntry(overflow, text, { now, maxEntries: 5 });
check('trims oldest entries', overflow.map(entry => entry.text).join('') === 'fedcb');
check('removes by text', removeEntry(limited, 'b').map(entry => entry.text).join('') === 'ca');

const filtered = filterEntries(first.concat({ text: 'Second', copiedAt: 1 }), 'SEC');
check('filters case-insensitively', filtered.length === 1 && filtered[0].text === 'Second');
check('empty search keeps all', filterEntries(first, '   ').length === 1);

const raw = {
    version: 1,
    entries: [
        { text: 'old', copiedAt: 10 },
        { text: 'new', copiedAt: 30 },
        { text: 'old', copiedAt: 20 },
        { text: '', copiedAt: 40 },
        { text: 'toolong'.repeat(4000), copiedAt: 50 },
        null,
    ],
};
const parsed = parseHistory(raw, { maxEntries: 5 });
check('parses and sorts newest entries', parsed.length === 2 &&
    parsed[0].text === 'new' && parsed[1].text === 'old');
check('rejects a bad version', parseHistory({ version: 2, entries: [] }, {}).length === 0);
const roundTrip = parseHistory(serializeHistory([{ text: 'round', copiedAt: 7 }]), {});
check('round-trips serialized history', roundTrip.length === 1 &&
    roundTrip[0].text === 'round' && roundTrip[0].copiedAt === 7);

check('builds a single-line preview', previewText('first\n  second') === 'first second');
check('truncates long previews', previewText('abcdefghij', 5) === 'abcd…');
check('summarizes lines', lineSummary('a\nb\nc') === '3 lines' &&
    lineSummary('a') === '1 line');
check('formats recent relative times', relativeTime(1000, 1000 + 30_000) === 'Just now' &&
    relativeTime(1000, 1000 + 120_000) === '2m ago' &&
    relativeTime(1000, 1000 + 7_200_000) === '2h ago' &&
    relativeTime(1000, 1000 + 172_800_000) === '2d ago');

const edited = updateEntry([{ text: 'old', copiedAt: 1 }, { text: 'keep', copiedAt: 2 }],
    'old', 'new', { now: 99, maxEntries: 5 });
check('updates entry text and refreshes recency', edited.length === 2 &&
    edited[0].text === 'new' && edited[0].copiedAt === 99 && edited[1].text === 'keep');
const dedupEdit = updateEntry([{ text: 'a', copiedAt: 1 }, { text: 'b', copiedAt: 2 }],
    'a', 'b', { now: 3, maxEntries: 5 });
check('updating to existing text deduplicates', dedupEdit.length === 1 &&
    dedupEdit[0].text === 'b' && dedupEdit[0].copiedAt === 3);
const invalidEdit = updateEntry([{ text: 'a', copiedAt: 1 }], 'a', '   ');
check('update rejects invalid new text', invalidEdit.length === 1 && invalidEdit[0].text === 'a');

if (failures > 0) {
    print(failures + ' clipboard test(s) failed');
    imports.system.exit(1);
}
print('clipboard tests OK');