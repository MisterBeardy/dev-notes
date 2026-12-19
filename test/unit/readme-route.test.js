// The README's "Your own route, built on parts" example, read from README.md itself so the two cannot drift, run
// against web Requests: it imports only public exports (./node and ./rules), keeps a note from a signed-in caller of
// its own origin, and refuses what it says it refuses. The app's sign-in is a stand-in that reads a cookie.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink, realpath, readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEV_NOTE_ERRORS as E, isNoteName, MAX_BODY_BYTES } from '../../src/core/rules.js';

const REPO = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const ORIGIN = 'https://staging.example.com';
const SESSION = "async function currentUser(request) { return request.headers.get('cookie') === 'session=ok' ? { name: globalThis.__longName ?? 'op' } : null; }";

let root;
let notesDir;
let longName = null;
Object.defineProperty(globalThis, '__longName', { get: () => longName, configurable: true });
let POST;
const saved = {};
before(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'devnotes-readme-route-')));
    notesDir = join(root, 'notes');
    await mkdir(join(root, 'node_modules', '@misterbeardy'), { recursive: true });
    await symlink(REPO, join(root, 'node_modules', '@misterbeardy', 'dev-notes'), 'dir');
    const readme = await readFile(join(REPO, 'README.md'), 'utf8');
    const m = readme.match(/```js\n(\/\/ app\/api\/notes\/route\.js[^\n]*\n[\s\S]*?)```/);
    assert.ok(m, 'README.md has the app/api/notes/route.js block');
    const line = "import { currentUser } from '@/lib/session'; // the app's own sign-in";
    assert.ok(m[1].includes(line));
    await writeFile(join(root, 'route.mjs'), m[1].replace(line, SESSION));
    for (const k of ['DEV_NOTES_DIR', 'NOTES_ROUTE']) saved[k] = process.env[k];
    process.env.DEV_NOTES_DIR = notesDir;
    process.env.NOTES_ROUTE = 'on';
    ({ POST } = await import(pathToFileURL(join(root, 'route.mjs')).href));
});
after(async () => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await rm(root, { recursive: true, force: true });
});

async function request({ headers = {}, note = 'The total wraps', shot = PNG, extra, context, body } = {}) {
    const f = new FormData();
    f.append('note', note);
    f.append('context', context ?? JSON.stringify({ path: '/quotes/1', query: '?token=abcdef' }));
    if (extra !== undefined) f.append('extra', extra);
    if (shot) f.append('screenshot', new File([shot], 'note.png', { type: 'image/png' }));
    const r = new Request(`${ORIGIN}/api/notes`, { method: 'POST', body: f });
    const bytes = Buffer.from(await r.arrayBuffer());
    const all = {
        origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'x-dev-notes': '1', cookie: 'session=ok',
        'content-type': r.headers.get('content-type'), 'content-length': String(bytes.length), ...headers,
    };
    const sent = typeof body === 'function' ? body(bytes) : bytes;
    return new Request(`http://127.0.0.1:3000/api/notes`, { method: 'POST', headers: Object.entries(all).filter(([, v]) => v !== undefined), body: sent, duplex: 'half' });
}

/** A body that arrives in chunks of `size`, as through a proxy; `cancelled` says whether the reader gave up. */
function chunked(bytes, size = 64 * 1024, then = null) {
    let at = 0;
    const state = { cancelled: false, sent: 0 };
    const stream = new ReadableStream({
        pull(c) {
            if (at < bytes.length) { const part = bytes.subarray(at, at + size); at += part.length; state.sent += part.length; c.enqueue(part); return; }
            if (then && state.sent < then) { const pad = new Uint8Array(size); state.sent += size; c.enqueue(pad); return; }
            c.close();
        },
        cancel() { state.cancelled = true; },
    });
    return { stream, state };
}

describe("the README's own route", () => {
    test('a signed-in caller of its origin: kept, with the user and the address scrubbed', async () => {
        const res = await POST(await request());
        const body = await res.json();
        assert.equal(res.status, 200, JSON.stringify(body));
        assert.ok(isNoteName(body.name));
        assert.equal(res.headers.get('cache-control'), 'no-store');
        const doc = JSON.parse(await readFile(join(notesDir, `${body.name}.json`), 'utf8'));
        assert.equal(doc.username, 'op');
        assert.equal(doc.query, undefined);
        assert.match(doc.path, /^\/quotes\/1/);
        assert.doesNotMatch(JSON.stringify(doc), /abcdef/);
        assert.ok((await readdir(notesDir)).includes(`${body.name}.png`));
    });
    test('refused: another origin, cross-site, no X-Dev-Notes, signed out, a large or unreadable length, not multipart, too much, unreadable JSON, not a PNG, empty', async () => {
        const cases = [
            [{ headers: { origin: 'https://evil.example' } }, 403, E.crossSite],
            [{ headers: { origin: undefined } }, 403, E.crossSite],
            [{ headers: { 'sec-fetch-site': 'cross-site' } }, 403, E.crossSite],
            [{ headers: { 'x-dev-notes': undefined } }, 403, E.crossSite],
            [{ headers: { cookie: undefined } }, 401, E.notAllowed],
            [{ headers: { 'content-length': String(64 * 1024 * 1024) } }, 413, E.shotTooLarge],
            [{ headers: { 'content-length': 'abc' } }, 413, E.shotTooLarge],
            [{ headers: { 'content-type': 'application/json' } }, 415, E.unreadable],
            [{ headers: { 'content-type': 'text/plain' }, body: () => 'note=hi' }, 415, E.unreadable],
            [{ extra: 'x'.repeat(9 * 1024) }, 400, E.extraTooLarge],
            [{ context: JSON.stringify({ pad: 'x'.repeat(33 * 1024) }) }, 400, E.contextTooLarge],
            [{ context: '{nope' }, 400, E.unreadable],
            [{ extra: '{nope' }, 400, E.unreadable],
            [{ shot: Buffer.from('GIF89a not a png at all, padded out') }, 400, E.notPng],
            [{ note: '   ' }, 400, E.empty],
        ];
        const before = (await readdir(notesDir)).length;
        for (const [over, status, error] of cases) {
            const res = await POST(await request(over));
            assert.equal(res.status, status, JSON.stringify(over));
            assert.deepEqual(await res.json(), { error });
        }
        assert.equal((await readdir(notesDir)).length, before);
    });
    test('no Content-Length (a chunked body through a proxy): taken, because the read is counted', async () => {
        const res = await POST(await request({ headers: { 'content-length': undefined }, body: (b) => chunked(b).stream }));
        assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
    });
    test('a Content-Length that lies (small, then far more arrives): 413, and the read stops near the cap', async () => {
        let state;
        const res = await POST(await request({ headers: { 'content-length': '1000' }, body: (b) => { const c = chunked(b, 1024 * 1024, MAX_BODY_BYTES * 3); state = c.state; return c.stream; } }));
        assert.equal(res.status, 413);
        assert.deepEqual(await res.json(), { error: E.shotTooLarge });
        assert.equal(state.cancelled, true);
        assert.ok(state.sent < MAX_BODY_BYTES * 2, `stopped reading near the cap (${state.sent})`);
    });
    test('an empty picture part is no picture; every answer is no-store and nosniff', async () => {
        const res = await POST(await request({ shot: Buffer.alloc(0) }));
        const body = await res.json();
        assert.equal(res.status, 200, JSON.stringify(body));
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        const doc = JSON.parse(await readFile(join(notesDir, `${body.name}.json`), 'utf8'));
        assert.equal(doc.screenshot, null);
        const refused = await POST(await request({ headers: { origin: 'https://evil.example' } }));
        assert.equal(refused.headers.get('cache-control'), 'no-store');
        assert.equal(refused.headers.get('x-content-type-options'), 'nosniff');
    });
    test('a long user name is cut to 100 characters', async () => {
        longName = 'o'.repeat(300);
        try {
            const body = await (await POST(await request())).json();
            const doc = JSON.parse(await readFile(join(notesDir, `${body.name}.json`), 'utf8'));
            assert.equal(doc.username, 'o'.repeat(100));
        } finally { longName = null; }
    });
    test('the notes folder cannot be written: 500 with the fixed sentence, the reason only in the log', async () => {
        const errors = [];
        const was = console.error;
        console.error = (...a) => errors.push(a.join(' '));
        try {
            await rm(notesDir, { recursive: true, force: true });
            await writeFile(notesDir, 'a file where the folder should be');
            const res = await POST(await request());
            assert.equal(res.status, 500);
            assert.deepEqual(await res.json(), { error: E.notSaved });
            assert.match(errors.join('\n'), /could not keep a note/);
        } finally {
            console.error = was;
            await rm(notesDir, { force: true });
            await mkdir(notesDir, { recursive: true });
        }
    });
    test('off unless the app turns it on', async () => {
        process.env.NOTES_ROUTE = '';
        try { assert.equal((await POST(await request())).status, 404); } finally { process.env.NOTES_ROUTE = 'on'; }
    });
});
