// Compatibility with the original app's notes, both ways:
// - its notes (test/fixture/original-format, shaped as its store writes them) read and mark here, in either place;
// - a note written here has every key the original app writes, in its order and of its types, so the original app's readers (its
//   list, its /notes routine, its pull's whole-note check) take it as one of their own.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, copyFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { saveNote, listNotes, countNotes } from '../../src/node/store.js';
import { readNotes, unprocessedNotes, markNoteProcessed, pulledDir } from '../../src/node/inbox.js';
import { checkNoteFiles, cleanContext, isNoteName, isPng } from '../../src/core/rules.js';

const FIXTURE = fileURLToPath(new URL('../fixture/original-format/', import.meta.url));
// The keys the original app's store writes, in its order, and what each may hold.
const ORIGINAL_KEYS = {
    note: 'string', createdAt: 'string', processed: 'boolean', summary: 'string|null', path: 'string', ids: 'object',
    panel: 'string|null', title: 'string|null', window: 'object|null', theme: 'string|null', commit: 'string|null',
    pageCommit: 'string|null', username: 'string|null', errors: 'array', screenshot: 'string|null',
    screenshotBytes: 'number|null', screenshotError: 'string|null',
};
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const fits = (doc) => {
    for (const [k, t] of Object.entries(ORIGINAL_KEYS)) assert.ok(t.split('|').includes(typeOf(doc[k])), `${k}: ${typeOf(doc[k])} is not ${t}`);
};

const copyFixture = async (to) => {
    await mkdir(to, { recursive: true });
    const names = (await readdir(FIXTURE)).filter((n) => n.endsWith('.json') || n.endsWith('.png'));
    for (const n of names) await copyFile(join(FIXTURE, n), join(to, n));
    return names;
};
const withDir = (fn) => async () => { const d = await mkdtemp(join(tmpdir(), 'devnotes-compat-')); try { await fn(d); } finally { await rm(d, { recursive: true, force: true }); } };

describe('notes from the original app, read here', () => {
    test('the fixtures are notes from the original app: names, keys, order, types, and whole by its pull\'s rule', async () => {
        const names = (await readdir(FIXTURE)).filter((n) => n.endsWith('.json'));
        assert.equal(names.length, 3);
        for (const n of names) {
            const base = n.slice(0, -5);
            assert.ok(isNoteName(base), base);
            const json = await readFile(join(FIXTURE, n));
            const doc = JSON.parse(json.toString('utf8'));
            assert.deepEqual(Object.keys(doc).slice(0, 17), Object.keys(ORIGINAL_KEYS), n);
            fits(doc);
            const png = doc.screenshot ? await readFile(join(FIXTURE, doc.screenshot)) : null;
            if (png) { assert.ok(isPng(png)); assert.equal(png.length, doc.screenshotBytes); }
            assert.equal(checkNoteFiles({ json, png }), null, n);
        }
    });

    test('at the top level: listed, counted against the cap, waiting, and marked handled', withDir(async (dir) => {
        await copyFixture(dir);
        assert.equal(await countNotes(dir), 3);
        assert.deepEqual((await listNotes(dir)).map((n) => n.name), [
            '20261201-103000-000-no-picture-this-time', '20261201-101500-007-reply-box-closes-after-sending', '20261201-100000-123-the-total-wraps-onto-two-lines',
        ]);
        const waiting = await unprocessedNotes(dir);
        assert.deepEqual(waiting.map((n) => [n.name, n.where, !!n.picture]), [
            ['20261201-101500-007-reply-box-closes-after-sending', 'laptop', true],
            ['20261201-103000-000-no-picture-this-time', 'laptop', false],
        ]);
        const before = JSON.parse(await readFile(waiting[0].json, 'utf8'));
        const after = await markNoteProcessed(dir, waiting[0].name, 'Reply box stays open; abc1234', { now: new Date('2026-12-02T00:00:00Z') });
        // Only the three handled keys change; everything the original app wrote stays as it was, in its order.
        assert.deepEqual(after, { ...before, processed: true, summary: 'Reply box stays open; abc1234', processedAt: '2026-12-02T00:00:00.000Z' });
        assert.deepEqual(Object.keys(after).slice(0, 17), Object.keys(ORIGINAL_KEYS));
        assert.equal((await unprocessedNotes(dir)).length, 1);
    }));

    test('in pulled/ (where the original app keeps notes from another host): waiting and marked there, never counted', withDir(async (dir) => {
        await copyFixture(pulledDir(dir));
        assert.equal(await countNotes(dir), 0);
        const waiting = await unprocessedNotes(dir);
        assert.deepEqual(waiting.map((n) => n.where), ['pulled', 'pulled']);
        await markNoteProcessed(dir, waiting[1].name, 'No change: already fixed');
        assert.equal(JSON.parse(await readFile(join(pulledDir(dir), `${waiting[1].name}.json`), 'utf8')).processed, true);
        assert.deepEqual(await readdir(dir), ['pulled']);
    }));
});

describe('a note written here, read by the original app', () => {
    test('every key of the original format, first, in its order and of its types; the new keys only after them', withDir(async (dir) => {
        const context = cleanContext({ path: '/play', query: '?level=2', width: 800, height: 600, dpr: 2, errors: ['TypeError: x'], capture: { dom: true, webgl: 1, method: 'swap' } });
        const png = await readFile(join(FIXTURE, '20261201-100000-123-the-total-wraps-onto-two-lines.png'));
        const { name } = await saveNote({ dir, note: 'Cube clips the HUD', context, png, commit: 'abc1234', commitDirty: false, extra: { level: 2 }, source: '@misterbeardy/dev-notes@0.0.0' });
        const json = await readFile(join(dir, `${name}.json`));
        const doc = JSON.parse(json.toString('utf8'));
        assert.deepEqual(Object.keys(doc), [...Object.keys(ORIGINAL_KEYS), 'schema', 'source', 'capture', 'extra', 'commitDirty']);
        fits(doc);
        assert.equal(doc.processed, false);
        assert.deepEqual(doc.ids, {});
        assert.equal(doc.username, null);
        // Whole by the original app's pull rule (checkPulledNote), with its picture.
        assert.equal(checkNoteFiles({ json, png: await readFile(join(dir, doc.screenshot)) }), null);
        // And the original app's /notes routine marks it the same way.
        const marked = await markNoteProcessed(dir, name, 'Fixed');
        assert.equal(marked.processed, true);
        assert.equal(marked.schema, 1);
    }));
    test('a note made here and one from the original app list together, oldest first', withDir(async (dir) => {
        await copyFixture(pulledDir(dir));
        await saveNote({ dir, note: 'later', now: new Date('2026-12-05T00:00:00Z') });
        const all = await readNotes(dir);
        assert.deepEqual(all.map((n) => n.where), ['pulled', 'pulled', 'pulled', 'laptop']);
    }));
});
