// Keeping notes on disk: where (and where never), the names, collisions, the cap, and what the JSON holds.
// The cases on names, collisions and the cap are ported from the original app's route tests.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveNotesDir, saveNote, listNotes, countNotes, FolderFull, NotesDirRefused } from '../../src/node/store.js';
import { isNoteName, MAX_NOTES_KEPT } from '../../src/core/rules.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const fresh = () => mkdtemp(join(tmpdir(), 'devnotes-store-'));
const withDir = (fn) => async () => { const d = await fresh(); try { await fn(d); } finally { await rm(d, { recursive: true, force: true }); } };

describe('the folder', () => {
    test('DEV_NOTES_DIR wins, then the option, else .devnotes in the project', () => {
        assert.equal(resolveNotesDir({ root: '/app', env: {} }), '/app/.devnotes');
        assert.equal(resolveNotesDir({ root: '/app', env: {}, dir: 'notes' }), '/app/notes');
        assert.equal(resolveNotesDir({ root: '/app', env: { DEV_NOTES_DIR: '/srv/notes' }, dir: 'notes' }), '/srv/notes');
        assert.equal(resolveNotesDir({ root: '/app', env: { DEV_NOTES_DIR: 'n2' } }), '/app/n2');
        assert.equal(resolveNotesDir({ root: '/app', env: { DEV_NOTES_DIR: '  ' } }), '/app/.devnotes');
    });
    test('never the project itself, a folder above it, or the top of the disk', () => {
        for (const dir of ['.', './', '..', '/', '/app/..']) {
            assert.throws(() => resolveNotesDir({ root: '/app', env: {}, dir }), NotesDirRefused, dir);
        }
    });
    test('never inside a folder the caller forbids (a public or build folder), which could serve or ship a note', () => {
        const forbidDirs = ['public', '/app/dist'];
        for (const dir of ['public', 'public/notes', 'dist', '/app/dist/x']) {
            assert.throws(() => resolveNotesDir({ root: '/app', env: {}, dir, forbidDirs }), /could be served or shipped/, dir);
        }
        assert.throws(() => resolveNotesDir({ root: '/app', env: { DEV_NOTES_DIR: '/app/public/n' }, forbidDirs }), NotesDirRefused);
        // A name that only starts the same is another folder.
        assert.equal(resolveNotesDir({ root: '/app', env: {}, dir: 'public-notes', forbidDirs }), '/app/public-notes');
        assert.equal(resolveNotesDir({ root: '/app', env: {}, dir: '.devnotes', forbidDirs: [null, '', 3] }), '/app/.devnotes');
    });
    test('a symbolic link is refused, and so is a file', withDir(async (d) => {
        await mkdir(join(d, 'elsewhere'));
        await symlink(join(d, 'elsewhere'), join(d, '.devnotes'));
        assert.throws(() => resolveNotesDir({ root: d, env: {} }), /symbolic link/);
        await writeFile(join(d, 'afile'), 'x');
        assert.throws(() => resolveNotesDir({ root: d, env: {}, dir: 'afile' }), /not a folder/);
        await mkdir(join(d, 'real'));
        assert.equal(resolveNotesDir({ root: d, env: {}, dir: 'real' }), resolve(d, 'real'));
    }));
    test('a folder that becomes a link after it was resolved is refused at the next save', withDir(async (d) => {
        const dir = resolveNotesDir({ root: d, env: {} });
        await mkdir(join(d, 'elsewhere'));
        await symlink(join(d, 'elsewhere'), dir);
        await assert.rejects(saveNote({ dir, note: 'x' }), NotesDirRefused);
        assert.deepEqual(await readdir(join(d, 'elsewhere')), []);
    }));
});

describe('a note that is kept', () => {
    test('a PNG and a JSON file with one base name, in the original app\'s format plus the new keys', withDir(async (dir) => {
        const context = { url: '/play?level=2', ids: {}, panel: null, title: 'Game', window: { width: 800, height: 600, dpr: 2 }, theme: null, pageCommit: null, errors: ['TypeError: boom'], screenshotError: null, capture: { dom: true, webgl: 1, method: 'swap' } };
        const now = new Date('2026-12-17T23:04:05.067Z');
        const { name, doc } = await saveNote({ dir, note: 'Cube clips the HUD', context, png: PNG, commit: 'abc1234', commitDirty: true, extra: { level: 2 }, source: '@misterbeardy/dev-notes@0.0.0', now });
        assert.equal(name, '20261217-230405-067-cube-clips-the-hud');
        assert.deepEqual((await readdir(dir)).sort(), [`${name}.json`, `${name}.png`]);
        assert.deepEqual(await readFile(join(dir, `${name}.png`)), PNG);
        const onDisk = JSON.parse(await readFile(join(dir, `${name}.json`), 'utf8'));
        assert.deepEqual(onDisk, doc);
        assert.deepEqual(Object.keys(onDisk), [
            'note', 'createdAt', 'processed', 'summary', 'path', 'ids', 'panel', 'title', 'window', 'theme', 'commit', 'pageCommit',
            'username', 'errors', 'screenshot', 'screenshotBytes', 'screenshotError', 'schema', 'source', 'capture', 'extra', 'commitDirty',
        ]);
        assert.equal(onDisk.processed, false);
        assert.equal(onDisk.summary, null);
        assert.equal(onDisk.path, '/play?level=2');
        assert.equal(onDisk.username, null);
        assert.equal(onDisk.screenshot, `${name}.png`);
        assert.equal(onDisk.screenshotBytes, PNG.length);
        assert.equal(onDisk.schema, 1);
        assert.deepEqual(onDisk.capture, { dom: true, webgl: 1, method: 'swap' });
        assert.deepEqual(onDisk.extra, { level: 2 });
        assert.equal(onDisk.commitDirty, true);
    }));
    test('with nothing but the note, every key is still there', withDir(async (dir) => {
        const { doc } = await saveNote({ dir, note: 'x' });
        assert.equal(doc.path, '/');
        assert.deepEqual(doc.ids, {});
        assert.equal(doc.window, null);
        assert.deepEqual(doc.errors, []);
        for (const k of ['panel', 'title', 'theme', 'commit', 'pageCommit', 'username', 'screenshot', 'screenshotBytes', 'screenshotError', 'source', 'capture', 'extra', 'commitDirty']) assert.equal(doc[k], null, k);
    }));
    test('the name is made here, from the time and the words', withDir(async (dir) => {
        const { name } = await saveNote({ dir, note: '../../etc/passwd Total WRONG!' });
        assert.match(name, /^\d{8}-\d{6}-\d{3}-etc-passwd-total-wrong$/);
        assert.ok(isNoteName(name));
    }));
    test('a note with no picture is still kept, as a JSON file alone', withDir(async (dir) => {
        await saveNote({ dir, note: 'x', context: { screenshotError: 'the browser made no picture' }, png: new Uint8Array(0) });
        const [only, ...rest] = await readdir(dir);
        assert.deepEqual(rest, []);
        assert.match(only, /\.json$/);
        assert.equal(JSON.parse(await readFile(join(dir, only), 'utf8')).screenshot, null);
    }));
    test('two notes at the same moment with the same words get different names', withDir(async (dir) => {
        const now = new Date('2026-12-17T20:00:00.000Z');
        const a = await saveNote({ dir, note: 'same', png: PNG, now });
        const b = await saveNote({ dir, note: 'same', png: PNG, now });
        assert.notEqual(a.name, b.name);
        assert.match(b.name, /-same-2$/);
    }));
    test('two notes written at once with the same name each get their own (the JSON name is reserved exclusively)', withDir(async (dir) => {
        const now = new Date('2026-12-17T21:00:00.000Z');
        const made = await Promise.all(Array.from({ length: 6 }, (_, i) => saveNote({ dir, note: 'race', context: { title: `t${i}` }, png: PNG, now })));
        assert.equal(new Set(made.map((m) => m.name)).size, 6);
        assert.deepEqual((await listNotes(dir)).map((n) => n.title).sort(), ['t0', 't1', 't2', 't3', 't4', 't5']);
        assert.equal((await readdir(dir)).filter((f) => f.endsWith('.png')).length, 6);
    }));
    test('a leftover picture of a name skips that name', withDir(async (dir) => {
        const now = new Date('2026-12-17T21:00:00.000Z');
        await writeFile(join(dir, '20261217-210000-000-left.png'), PNG);
        const { name } = await saveNote({ dir, note: 'left', now });
        assert.equal(name, '20261217-210000-000-left-2');
    }));
    test('a JSON file still empty (being written) is skipped, and a note cannot rename itself', withDir(async (dir) => {
        await writeFile(join(dir, '20261217-100000-000-pending.json'), '');
        await writeFile(join(dir, '20261217-100001-000-forged.json'), JSON.stringify({ note: 'x', name: '../../evil' }));
        assert.deepEqual((await listNotes(dir)).map((n) => n.name), ['20261217-100001-000-forged']);
    }));
    test('nothing is left under a temporary name, and the newest is listed first', withDir(async (dir) => {
        await saveNote({ dir, note: 'older', now: new Date('2026-12-17T10:00:00Z') });
        await saveNote({ dir, note: 'newer', png: PNG, now: new Date('2026-12-17T11:00:00Z') });
        assert.deepEqual((await readdir(dir)).filter((f) => f.startsWith('.')), []);
        assert.deepEqual((await listNotes(dir, { take: 10 })).map((n) => n.note), ['newer', 'older']);
        assert.equal((await listNotes(dir, { take: 1.5 })).length, 1);
        assert.deepEqual(await listNotes(null), []);
    }));
    test('a file that is not a note is never listed, and a broken one is skipped', withDir(async (dir) => {
        await writeFile(join(dir, 'README.json'), '{}');
        await writeFile(join(dir, '20261217-100000-000-broken.json'), '{not json');
        await saveNote({ dir, note: 'good' });
        assert.deepEqual((await listNotes(dir)).map((n) => n.note), ['good']);
    }));
    test('a full folder refuses the next note and deletes nothing', withDir(async (dir) => {
        for (let i = 0; i < MAX_NOTES_KEPT; i++) await writeFile(join(dir, `20261217-100000-${String(i % 1000).padStart(3, '0')}-n${i}.json`), '{}');
        await assert.rejects(saveNote({ dir, note: 'one more' }), FolderFull);
        assert.equal(await countNotes(dir), MAX_NOTES_KEPT);
        assert.equal((await readdir(dir)).length, MAX_NOTES_KEPT);
    }));
    test('the cap can be lowered', withDir(async (dir) => {
        await saveNote({ dir, note: 'a', maxNotes: 2 });
        await saveNote({ dir, note: 'b', maxNotes: 2 });
        await assert.rejects(saveNote({ dir, note: 'c', maxNotes: 2 }), (e) => e.folderFull === true);
    }));
    test('notes in pulled/ are not counted against the cap and not listed', withDir(async (dir) => {
        const pulled = join(dir, 'pulled');
        await mkdir(pulled, { recursive: true });
        for (let i = 0; i < 5; i++) await writeFile(join(pulled, `20261217-100000-00${i}-n${i}.json`), '{"note":"old"}');
        assert.equal(await countNotes(dir), 0);
        assert.deepEqual(await listNotes(dir), []);
        await saveNote({ dir, note: 'new', maxNotes: 1 });
        assert.equal(await countNotes(dir), 1);
    }));
    test('a JSON file that cannot be written takes its picture back off the disk', withDir(async (dir) => {
        await saveNote({ dir, note: 'kept', png: PNG });
        const before = (await readdir(dir)).sort();
        // A value JSON cannot write (a BigInt): the picture is already in place when the JSON step fails.
        await assert.rejects(saveNote({ dir, note: 'x', context: { ids: { n: 1n } }, png: PNG }));
        assert.deepEqual((await readdir(dir)).sort(), before);
    }));
    test('no folder: refused', async () => {
        await assert.rejects(saveNote({ dir: null, note: 'x' }), /no folder/);
    });
});
