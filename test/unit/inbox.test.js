// The notes waiting to be handled, and marking one handled. Ported from the original app's tests of its
// laptop inbox, without the parts that only its pull uses.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pulledDir, readNotes, unprocessedNotes, markNoteProcessed } from '../../src/node/inbox.js';

const A = '20261217-230405-067-this-total-is-wrong';
const B = '20261217-230406-001-button-wraps';
const C = '20261218-010000-000-note';
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...new Array(16).fill(1)]);
const noteJson = (note = 'x', extra = {}) => JSON.stringify({ note, createdAt: '2026-12-17T23:04:05.067Z', processed: false, summary: null, ...extra });
const fresh = () => mkdtemp(join(tmpdir(), 'devnotes-inbox-'));
const withDir = (fn) => async () => { const d = await fresh(); try { await fn(d); } finally { await rm(d, { recursive: true, force: true }); } };
const P = pulledDir;

describe('the notes waiting', () => {
    test('pulled notes live in pulled/', () => assert.equal(pulledDir('/repo/.devnotes'), '/repo/.devnotes/pulled'));

    test('the list holds the notes made here and the pulled ones, oldest first; reservations, bad names and handled notes left out', withDir(async (dir) => {
        await mkdir(P(dir), { recursive: true });
        await writeFile(join(P(dir), `${C}.json`), noteJson('c'));
        await writeFile(join(P(dir), `${A}.json`), noteJson('a'));
        await writeFile(join(P(dir), `${A}.png`), PNG);
        await writeFile(join(dir, `${B}.json`), noteJson('own'));
        await writeFile(join(dir, '20261217-000000-000-pending.json'), '');
        await writeFile(join(P(dir), '20261217-000000-000-done.json'), noteJson('d', { processed: true }));
        await writeFile(join(dir, 'README.json'), noteJson('r'));
        const all = await readNotes(dir);
        assert.deepEqual(all.map((n) => [n.name, n.where]), [['20261217-000000-000-done', 'pulled'], [A, 'pulled'], [B, 'laptop'], [C, 'pulled']]);
        const waiting = await unprocessedNotes(dir);
        assert.deepEqual(waiting.map((n) => [n.name, n.where, n.picture, n.json]),
            [[A, 'pulled', join(P(dir), `${A}.png`), join(P(dir), `${A}.json`)], [B, 'laptop', null, join(dir, `${B}.json`)], [C, 'pulled', null, join(P(dir), `${C}.json`)]]);
        assert.equal(waiting.some((n) => n.inBoth), false);
        await writeFile(join(dir, `${C}.json`), noteJson('c-own'));
        assert.deepEqual((await unprocessedNotes(dir)).filter((n) => n.name === C).map((n) => [n.where, n.inBoth]), [['laptop', true], ['pulled', true]]);
    }));

    test('no folder yet: no notes', async () => {
        assert.deepEqual(await readNotes(join(tmpdir(), 'devnotes-inbox-does-not-exist')), []);
    });

    test('a symbolic link is not a note, and neither is a linked picture', withDir(async (dir) => {
        const outside = await fresh();
        try {
            await writeFile(join(outside, 'secret.json'), noteJson('from outside'));
            await writeFile(join(outside, 'secret.png'), PNG);
            await symlink(join(outside, 'secret.json'), join(dir, `${A}.json`));
            await writeFile(join(dir, `${B}.json`), noteJson('b'));
            await symlink(join(outside, 'secret.png'), join(dir, `${B}.png`));
            const all = await readNotes(dir);
            assert.deepEqual(all.map((n) => [n.name, n.picture]), [[B, null]]);
            await assert.rejects(markNoteProcessed(dir, A, 'x'), /not a regular file/);
            assert.equal(JSON.parse(await readFile(join(outside, 'secret.json'), 'utf8')).processed, false);
        } finally { await rm(outside, { recursive: true, force: true }); }
    }));
});

describe('a folder that is a link', () => {
    test('a pulled/ that is a symbolic link is refused for listing and for marking, and nothing is written through it', withDir(async (dir) => {
        const outside = await fresh();
        try {
            await writeFile(join(outside, `${A}.json`), noteJson('outside'));
            await symlink(outside, P(dir));
            await writeFile(join(dir, `${B}.json`), noteJson('own'));
            await assert.rejects(readNotes(dir), /symbolic link/);
            await assert.rejects(unprocessedNotes(dir), /symbolic link/);
            await assert.rejects(markNoteProcessed(dir, A, 'x'), /symbolic link/);
            await assert.rejects(markNoteProcessed(dir, B, 'x'), /symbolic link/);
            assert.equal(JSON.parse(await readFile(join(outside, `${A}.json`), 'utf8')).processed, false);
            assert.equal(JSON.parse(await readFile(join(dir, `${B}.json`), 'utf8')).processed, false);
        } finally { await rm(outside, { recursive: true, force: true }); }
    }));
    test('a notes folder that is a symbolic link is refused too', withDir(async (dir) => {
        await mkdir(join(dir, 'real'));
        await writeFile(join(dir, 'real', `${A}.json`), noteJson('a'));
        await symlink(join(dir, 'real'), join(dir, 'link'));
        await assert.rejects(readNotes(join(dir, 'link')), /symbolic link/);
        await assert.rejects(markNoteProcessed(join(dir, 'link'), A, 'x'), /symbolic link/);
    }));
});

describe('marking a note handled', () => {
    test('by name in either place, atomically; refused for a bad name, a name in both, a missing note, a reservation or a second time', withDir(async (dir) => {
        await mkdir(P(dir), { recursive: true });
        await writeFile(join(P(dir), `${A}.json`), noteJson('a', { path: '/levels/x' }));
        await writeFile(join(dir, `${B}.json`), noteJson('own'));
        await writeFile(join(P(dir), `${C}.json`), '');
        const doc = await markNoteProcessed(dir, A, 'Fixed the total', { now: new Date('2026-12-18T00:00:00Z') });
        assert.equal(doc.processed, true);
        assert.deepEqual(JSON.parse(await readFile(join(P(dir), `${A}.json`), 'utf8')),
            { note: 'a', createdAt: '2026-12-17T23:04:05.067Z', processed: true, summary: 'Fixed the total', path: '/levels/x', processedAt: '2026-12-18T00:00:00.000Z' });
        await markNoteProcessed(dir, B, 'Own note handled');
        assert.equal(JSON.parse(await readFile(join(dir, `${B}.json`), 'utf8')).summary, 'Own note handled');
        await assert.rejects(markNoteProcessed(dir, A, 'again'), /already marked/);
        assert.equal((await markNoteProcessed(dir, A, 'again', { again: true })).summary, 'again');
        await assert.rejects(markNoteProcessed(dir, `../${A}`, 'x'), /not a note name/);
        await assert.rejects(markNoteProcessed(dir, 'README', 'x'), /not a note name/);
        await assert.rejects(markNoteProcessed(dir, '20261219-000000-000-absent', 'x'), /no note called/);
        await assert.rejects(markNoteProcessed(dir, C, 'x'), /still being written/);
        await assert.rejects(markNoteProcessed(dir, A, '', { again: true }), /one line/);
        await writeFile(join(dir, `${A}.json`), noteJson('a-own'));
        await assert.rejects(markNoteProcessed(dir, A, 'x', { again: true }), /in both/);
        assert.equal(JSON.parse(await readFile(join(dir, `${A}.json`), 'utf8')).processed, false);
        assert.deepEqual((await readdir(dir)).sort(), [`${A}.json`, `${B}.json`, 'pulled']);
        assert.deepEqual((await readdir(P(dir))).sort(), [`${A}.json`, `${C}.json`]);
    }));
    test('a JSON that is not JSON is refused and left as it was', withDir(async (dir) => {
        await writeFile(join(dir, `${A}.json`), '{oops');
        await assert.rejects(markNoteProcessed(dir, A, 'x'), /could not be read/);
        assert.equal(await readFile(join(dir, `${A}.json`), 'utf8'), '{oops');
    }));
});
