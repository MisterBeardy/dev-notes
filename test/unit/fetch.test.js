// The fetch-style handler (handleNoteRequest, createNoteRequestHandler, handleKeysRequest): a web Request in, a
// Response out, as a Next.js route handler calls it. Every check it shares with the Connect handler is run through
// both and must give the same answer.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { handleNoteRequest, createNoteRequestHandler, handleKeysRequest, keysScript } from '../../src/node/fetch.js';
import { createDevNotesHandler, NOTE_ROUTE } from '../../src/node/handler.js';
import { isNoteName, MAX_BODY_BYTES, DEV_NOTE_ERRORS as E } from '../../src/core/rules.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const silent = { error() {}, warn() {} };
const HOST = '127.0.0.1:4000';
const ORIGIN = `http://${HOST}`;
const URL_ = `${ORIGIN}/api/dev-notes`;

/** The multipart body the widget sends: `{ type, bytes }`. */
async function form({ note = 'The cube clips the HUD', context = { path: '/play' }, shot = PNG, extra } = {}) {
    const f = new FormData();
    if (note !== null) f.append('note', note);
    if (context) f.append('context', typeof context === 'string' ? context : JSON.stringify(context));
    if (extra !== undefined) f.append('extra', typeof extra === 'string' ? extra : JSON.stringify(extra));
    if (shot) f.append('screenshot', typeof shot === 'string' ? shot : new File([shot], 'note.png', { type: 'image/png' }));
    const r = new Request('http://x.test/', { method: 'POST', body: f });
    return { type: r.headers.get('content-type'), bytes: Buffer.from(await r.arrayBuffer()) };
}

/** A Request as a same-origin widget sends it; `headers` override (undefined leaves one out). */
async function noteRequest({ url = URL_, headers = {}, method = 'POST', body, ...formOpts } = {}) {
    const { type, bytes } = await form(formOpts);
    const h = Object.entries({ host: HOST, origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'x-dev-notes': '1', 'content-type': type, ...headers })
        .filter(([, v]) => v !== undefined);
    return new Request(url, { method, headers: h, body: method === 'GET' || method === 'HEAD' ? undefined : (body ?? bytes), duplex: 'half' });
}

async function tempRoot() {
    const root = await mkdtemp(join(tmpdir(), 'devnotes-fetch-'));
    return { root, notes: async () => (await readdir(join(root, '.devnotes')).catch(() => [])).filter((n) => !n.startsWith('.')).sort(), cleanup: () => rm(root, { recursive: true, force: true }) };
}

describe('handleNoteRequest: a note that is kept', () => {
    let t;
    beforeEach(async () => { t = await tempRoot(); });
    after(() => t?.cleanup());

    test('loopback, same origin, the header: 200, the two files, no-store and nosniff', async () => {
        const res = await handleNoteRequest(await noteRequest({ extra: { level: 2 } }), { root: t.root, env: {}, git: false, logger: silent, remoteAddress: '127.0.0.1' });
        const body = await res.json();
        assert.equal(res.status, 200, JSON.stringify(body));
        assert.equal(body.ok, true);
        assert.ok(isNoteName(body.name));
        assert.deepEqual(await t.notes(), [`${body.name}.json`, `${body.name}.png`]);
        const doc = JSON.parse(await readFile(join(t.root, '.devnotes', `${body.name}.json`), 'utf8'));
        assert.equal(doc.note, 'The cube clips the HUD');
        assert.deepEqual(doc.extra, { level: 2 });
        assert.equal(res.headers.get('cache-control'), 'no-store');
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        await t.cleanup();
    });
    test('remoteAddress may be a function, async, and IPv6 or IPv4-mapped loopback', async () => {
        for (const remoteAddress of [() => '::1', async () => '::ffff:127.0.0.1', (r) => (r instanceof Request ? '127.0.0.9' : 'x')]) {
            const res = await handleNoteRequest(await noteRequest(), { root: t.root, env: {}, git: false, logger: silent, remoteAddress });
            assert.equal(res.status, 200, String(remoteAddress));
        }
        assert.equal((await t.notes()).length, 6);
        await t.cleanup();
    });
    test('https: the scheme comes from the request URL, and Origin must match it', async () => {
        const opts = { root: t.root, env: {}, git: false, logger: silent, remoteAddress: '127.0.0.1' };
        assert.equal((await handleNoteRequest(await noteRequest({ url: `https://${HOST}/api/dev-notes`, headers: { origin: `https://${HOST}` } }), opts)).status, 200);
        assert.equal((await handleNoteRequest(await noteRequest({ url: `https://${HOST}/api/dev-notes` }), opts)).status, 403);
        await t.cleanup();
    });
});

describe('handleNoteRequest: who may ask', () => {
    let t;
    let opts;
    before(async () => { t = await tempRoot(); opts = { root: t.root, env: {}, git: false, logger: silent, remoteAddress: '127.0.0.1' }; });
    after(() => t.cleanup());

    test('an unknown address fails closed: 404, unless the app says allowUnknownRemote', async () => {
        for (const remoteAddress of [undefined, null, '', () => undefined, () => { throw new Error('no'); }, async () => null]) {
            const res = await handleNoteRequest(await noteRequest(), { ...opts, remoteAddress });
            assert.equal(res.status, 404, String(remoteAddress));
        }
        assert.equal((await handleNoteRequest(await noteRequest(), { ...opts, remoteAddress: undefined, allowUnknownRemote: true })).status, 200);
        // allowUnknownRemote never lets a known, non-loopback address in.
        assert.equal((await handleNoteRequest(await noteRequest(), { ...opts, remoteAddress: '192.0.2.7', allowUnknownRemote: true })).status, 404);
    });
    test('another machine: 404, and X-Forwarded-For is never read', async () => {
        for (const remoteAddress of ['192.0.2.7', '198.51.100.1', '::ffff:192.0.2.7', 'fe80::1', '0.0.0.0', 'localhost']) {
            assert.equal((await handleNoteRequest(await noteRequest(), { ...opts, remoteAddress })).status, 404, remoteAddress);
        }
        const res = await handleNoteRequest(await noteRequest({ headers: { 'x-forwarded-for': '127.0.0.1' } }), { ...opts, remoteAddress: undefined });
        assert.equal(res.status, 404);
    });
    test('a Host that is not local: 404; allowedHosts adds names', async () => {
        for (const host of ['evil.test', 'evil.test:4000', '', undefined, '127.0.0.1.evil.test']) {
            const res = await handleNoteRequest(await noteRequest({ headers: { host, origin: `http://${host}` } }), opts);
            assert.equal(res.status, 404, String(host));
        }
        const named = await noteRequest({ url: 'http://game.example.test:4000/api/dev-notes', headers: { host: 'game.example.test:4000', origin: 'http://game.example.test:4000' } });
        assert.equal((await handleNoteRequest(named, { ...opts, allowedHosts: ['.example.test'] })).status, 200);
    });
    test('production (NODE_ENV=production): 404 to everything, unless allowProduction', async () => {
        assert.equal((await handleNoteRequest(await noteRequest(), { ...opts, env: { NODE_ENV: 'production' } })).status, 404);
        assert.equal((await handleNoteRequest(await noteRequest(), { ...opts, env: { NODE_ENV: 'production' }, allowProduction: true })).status, 200);
        const before = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        try {
            const { env: _env, ...rest } = opts;
            assert.equal((await handleNoteRequest(await noteRequest(), { ...rest, dir: join(t.root, '.devnotes') })).status, 404, 'process.env by default');
        } finally {
            if (before === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = before;
        }
    });
    test('a request whose path reaches the notes folder: 404, whatever the route', async () => {
        for (const path of ['/.devnotes/x.json', '/%2edevnotes/x.png', '/a/..%2f.DevNotes/x', '/%252edevnotes/']) {
            const res = await handleNoteRequest(await noteRequest({ url: `${ORIGIN}${path}` }), opts);
            assert.equal(res.status, 404, path);
        }
    });
    test("a Content-Length that is not a number: 400 (Node's own server refuses it before the Connect handler)", async () => {
        const res = await handleNoteRequest(await noteRequest({ headers: { 'content-length': 'abc' } }), opts);
        assert.equal(res.status, 400);
    });
    test('not POST: 405', async () => {
        const res = await handleNoteRequest(await noteRequest({ method: 'GET' }), opts);
        assert.equal(res.status, 405);
        assert.equal(res.headers.get('allow'), 'POST');
    });
});

describe('handleNoteRequest: authorize', () => {
    let t;
    let opts;
    before(async () => { t = await tempRoot(); opts = { root: t.root, env: {}, git: false, logger: silent, remoteAddress: '127.0.0.1' }; });
    after(() => t.cleanup());

    test('true lets it in; false, nothing or a throw refuse it with 403', async () => {
        assert.equal((await handleNoteRequest(await noteRequest(), { ...opts, authorize: () => true })).status, 200);
        assert.equal((await handleNoteRequest(await noteRequest(), { ...opts, authorize: async () => true })).status, 200);
        for (const authorize of [() => false, () => undefined, () => 'yes', () => 1, () => { throw new Error('no session'); }, async () => { throw new Error('x'); }]) {
            const res = await handleNoteRequest(await noteRequest(), { ...opts, authorize });
            assert.equal(res.status, 403, String(authorize));
            assert.deepEqual(await res.json(), { error: E.notAllowed });
        }
    });
    test('a Response is answered as it is', async () => {
        const res = await handleNoteRequest(await noteRequest(), { ...opts, authorize: () => new Response('sign in first', { status: 401 }) });
        assert.equal(res.status, 401);
        assert.equal(await res.text(), 'sign in first');
        assert.equal(res.headers.get('cache-control'), 'no-store', 'the base headers are added');
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    });
    test("a Response that sets its own Cache-Control keeps it; its other headers and cookies are kept", async () => {
        const answer = () => {
            const h = new Headers({ 'cache-control': 'private, max-age=0', 'x-why': 'session' });
            h.append('set-cookie', 'a=1; Path=/');
            h.append('set-cookie', 'b=2; Path=/');
            return new Response('no', { status: 401, statusText: 'Unauthorized', headers: h });
        };
        const res = await handleNoteRequest(await noteRequest(), { ...opts, authorize: answer });
        assert.equal(res.status, 401);
        assert.equal(res.statusText, 'Unauthorized');
        assert.equal(res.headers.get('cache-control'), 'private, max-age=0');
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(res.headers.get('x-why'), 'session');
        assert.deepEqual(res.headers.getSetCookie(), ['a=1; Path=/', 'b=2; Path=/']);
        assert.equal(await res.text(), 'no');
    });
    test('it gets the request (a CSRF header the page sent through mount({ headers }))', async () => {
        const authorize = (request) => request.headers.get('x-csrf') === 'tok';
        assert.equal((await handleNoteRequest(await noteRequest({ headers: { 'x-csrf': 'tok' } }), { ...opts, authorize })).status, 200);
        assert.equal((await handleNoteRequest(await noteRequest({ headers: { 'x-csrf': 'nope' } }), { ...opts, authorize })).status, 403);
    });
    test('it runs only after the origin checks, and before the body is read', async () => {
        let calls = 0;
        const authorize = () => { calls++; return false; };
        assert.equal((await handleNoteRequest(await noteRequest({ headers: { origin: 'http://evil.test' } }), { ...opts, authorize })).status, 403);
        assert.equal((await handleNoteRequest(await noteRequest({ headers: { 'x-dev-notes': undefined } }), { ...opts, authorize })).status, 403);
        assert.equal((await handleNoteRequest(await noteRequest(), { ...opts, remoteAddress: '192.0.2.1', authorize })).status, 404);
        assert.equal(calls, 0);
        let read = false;
        const body = new ReadableStream({ pull(c) { read = true; c.close(); } }, { highWaterMark: 0 });
        const res = await handleNoteRequest(await noteRequest({ body }), { ...opts, authorize });
        assert.equal(res.status, 403);
        assert.equal(calls, 1);
        assert.equal(read, false, 'the body was not read');
    });
});

describe('handleNoteRequest: the size cap and the limits', () => {
    test('a declared length over the cap: 413 before reading; a stream that goes over: 413 and cancelled', async () => {
        const t = await tempRoot();
        try {
            const opts = { root: t.root, env: {}, git: false, logger: silent, remoteAddress: '127.0.0.1' };
            const declared = await handleNoteRequest(await noteRequest({ headers: { 'content-length': String(MAX_BODY_BYTES + 1) } }), opts);
            assert.equal(declared.status, 413);
            let cancelled = false;
            let sent = 0;
            const chunk = new Uint8Array(1024 * 1024);
            const body = new ReadableStream({
                pull(c) { sent += chunk.length; c.enqueue(chunk); if (sent > MAX_BODY_BYTES * 3) c.close(); },
                cancel() { cancelled = true; },
            });
            const res = await handleNoteRequest(await noteRequest({ body }), opts);
            assert.equal(res.status, 413);
            assert.equal(cancelled, true);
            assert.ok(sent < MAX_BODY_BYTES * 2, `stopped reading near the cap (${sent})`);
            assert.deepEqual(await t.notes(), []);
        } finally { await t.cleanup(); }
    });
    test('the hourly brake holds across calls with fresh options (and a reloaded route module)', async () => {
        const t = await tempRoot();
        try {
            const opts = () => ({ root: t.root, env: {}, git: false, logger: silent, remoteAddress: '127.0.0.1', perHour: 2 });
            assert.equal((await handleNoteRequest(await noteRequest(), opts())).status, 200);
            assert.equal((await handleNoteRequest(await noteRequest(), opts())).status, 200);
            const third = await handleNoteRequest(await noteRequest(), opts());
            assert.equal(third.status, 429);
        } finally { await t.cleanup(); }
    });
    test('the folder cap: 507', async () => {
        const t = await tempRoot();
        try {
            const opts = { root: t.root, env: {}, git: false, logger: silent, remoteAddress: '127.0.0.1', maxNotes: 1 };
            assert.equal((await handleNoteRequest(await noteRequest(), opts)).status, 200);
            assert.equal((await handleNoteRequest(await noteRequest(), opts)).status, 507);
        } finally { await t.cleanup(); }
    });
    test('a notes folder that is refused: 500 with a fixed sentence, the reason only in the log', async () => {
        const t = await tempRoot();
        try {
            const logged = [];
            const res = await handleNoteRequest(await noteRequest(), { root: t.root, env: {}, git: false, remoteAddress: '127.0.0.1', dir: 'public/notes', forbidDirs: ['public'], logger: { error: (m) => logged.push(m) } });
            assert.equal(res.status, 500);
            assert.doesNotMatch(JSON.stringify(await res.json()), /public/);
            assert.match(logged.join(' '), /could be served/);
        } finally { await t.cleanup(); }
    });
    test('createNoteRequestHandler: one handler, its own brake, a bad folder throws when made', async () => {
        const t = await tempRoot();
        try {
            const POST = createNoteRequestHandler({ root: t.root, env: {}, git: false, logger: silent, remoteAddress: '127.0.0.1', perHour: 1 });
            assert.equal((await POST(await noteRequest())).status, 200);
            assert.equal((await POST(await noteRequest())).status, 429);
            assert.throws(() => createNoteRequestHandler({ root: t.root, env: {}, dir: 'public/n', forbidDirs: ['public'] }), /could be served/);
        } finally { await t.cleanup(); }
    });
});

/* ---- the same checks, both handlers ---------------------------------------------------------------------------- */

/** A Connect server for one case of the parity table, answering on NOTE_ROUTE. */
async function connectServer(root, options = {}) {
    const handler = createDevNotesHandler({ root, env: {}, git: false, logger: silent, ...options });
    const server = http.createServer((req, res) => handler(req, res, () => { res.writeHead(299); res.end(); }));
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    return { handler, port: server.address().port, close: () => new Promise((ok) => server.close(ok)) };
}

function connectPost(port, headers, body) {
    return new Promise((ok) => {
        const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: NOTE_ROUTE, headers, agent: false }, (res) => {
            const got = [];
            res.on('data', (c) => got.push(c));
            res.on('end', () => { let json = null; try { json = JSON.parse(Buffer.concat(got).toString('utf8')); } catch { /* */ } ok({ status: res.statusCode, json }); });
        });
        req.on('error', () => ok({ status: 'cut' }));
        req.end(body);
    });
}

describe('the Connect and the fetch-style handler give the same answers', () => {
    // [what, headers, form, { connect: Connect handler options, fetch: handleNoteRequest options, times: sends }]
    const cases = [
        ['a good note', {}, {}],
        ['another site', { origin: 'http://evil.test' }, {}],
        ['Origin null', { origin: 'null' }, {}],
        ['no Origin', { origin: undefined }, {}],
        ['Sec-Fetch-Site cross-site', { 'sec-fetch-site': 'cross-site' }, {}],
        ['no X-Dev-Notes', { 'x-dev-notes': undefined }, {}],
        ['X-Dev-Notes 0', { 'x-dev-notes': '0' }, {}],
        ['not multipart', { 'content-type': 'application/json' }, {}],
        ['an empty note', {}, { note: '  ' }],
        ['a note too long', {}, { note: 'x'.repeat(2001) }],
        ['not a PNG', {}, { shot: Buffer.from('GIF89a not a png') }],
        ['a screenshot as text', {}, { shot: 'data:image/png;base64,AAAA' }],
        ['context not JSON', {}, { context: '{nope' }],
        ['context too large', {}, { context: JSON.stringify({ path: '/', pad: 'x'.repeat(33 * 1024) }) }],
        ['extra too large', {}, { extra: { pad: 'x'.repeat(9 * 1024) } }],
        // The Connect handler answers 413 and then closes the connection, so a client still sending the body can see
        // the connection cut before it reads the answer: either counts as the 413.
        ['a body over the cap', {}, { shot: Buffer.concat([PNG, Buffer.alloc(MAX_BODY_BYTES)]) }, { cutIs: 413 }],
        ['a foreign Host', { host: 'evil.test', origin: 'http://evil.test' }, {}],
        ['another machine', {}, {}, { connect: { remoteAddressOf: () => '192.0.2.7' }, fetch: { remoteAddress: '192.0.2.7' } }],
        ['the hourly limit (the second of one an hour)', {}, {}, { connect: { perHour: 1 }, fetch: { perHour: 1 }, times: 2 }],
        ['the folder full (the second of one)', {}, {}, { connect: { maxNotes: 1 }, fetch: { maxNotes: 1 }, times: 2 }],
    ];

    for (const [what, headers, formOpts, extra = {}] of cases) {
        test(what, async () => {
            const connectRoot = await mkdtemp(join(tmpdir(), 'devnotes-parity-c-'));
            const fetchRoot = await mkdtemp(join(tmpdir(), 'devnotes-parity-f-'));
            const c = await connectServer(connectRoot, extra.connect);
            try {
                const host = `127.0.0.1:${c.port}`;
                const { type, bytes } = await form(formOpts);
                const all = { host, origin: `http://${host}`, 'sec-fetch-site': 'same-origin', 'x-dev-notes': '1', 'content-type': type, 'content-length': String(bytes.length), ...headers };
                const sent = Object.entries(all).filter(([, v]) => v !== undefined);
                let viaConnect;
                let viaFetch;
                for (let i = 0; i < (extra.times || 1); i++) {
                    viaConnect = await connectPost(c.port, Object.fromEntries(sent), bytes);
                    // The fetch-style request is made for the same origin as the Connect one, so Host and Origin agree.
                    const res = await handleNoteRequest(new Request(`http://${host}${NOTE_ROUTE}`, { method: 'POST', headers: sent, body: bytes, duplex: 'half' }), {
                        root: fetchRoot, env: {}, git: false, logger: silent, remoteAddress: '127.0.0.1', ...extra.fetch,
                    });
                    viaFetch = { status: res.status, json: await res.json().catch(() => null) };
                }
                if (viaConnect.status === 'cut' && extra.cutIs) viaConnect = { status: extra.cutIs, json: viaFetch.json };
                assert.equal(viaFetch.status, viaConnect.status, `${what}: fetch ${viaFetch.status}, Connect ${viaConnect.status}`);
                if (viaConnect.status === 200) assert.equal(viaFetch.json.ok, true);
                else assert.deepEqual(viaFetch.json, viaConnect.json);
                if (extra.cutIs) {
                    // Whatever the client saw, nothing was kept by either.
                    const kept = async (r) => (await readdir(join(r, '.devnotes')).catch(() => [])).filter((n) => !n.startsWith('.'));
                    assert.deepEqual(await kept(connectRoot), []);
                    assert.deepEqual(await kept(fetchRoot), []);
                }
            } finally {
                await c.close();
                await rm(connectRoot, { recursive: true, force: true });
                await rm(fetchRoot, { recursive: true, force: true });
            }
        });
    }
});

describe('the Connect handler: authorize', () => {
    test('true lets a note in; anything else is 403 with the same sentence', async () => {
        const root = await mkdtemp(join(tmpdir(), 'devnotes-connect-auth-'));
        let allow = false;
        const seen = [];
        const handler = createDevNotesHandler({ root, env: {}, git: false, logger: silent, authorize: (req) => { seen.push(req.headers['x-csrf']); return allow; } });
        const server = http.createServer((req, res) => handler(req, res, () => { res.writeHead(299); res.end(); }));
        await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
        try {
            const port = server.address().port;
            const { type, bytes } = await form();
            const headers = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'x-dev-notes': '1', 'x-csrf': 'tok', 'content-type': type, 'content-length': String(bytes.length) };
            const refused = await connectPost(port, headers, bytes);
            assert.equal(refused.status, 403);
            assert.deepEqual(refused.json, { error: E.notAllowed });
            allow = true;
            assert.equal((await connectPost(port, headers, bytes)).status, 200);
            assert.deepEqual(seen, ['tok', 'tok']);
        } finally {
            await new Promise((ok) => server.close(ok));
            await rm(root, { recursive: true, force: true });
        }
    });
});

test('the Connect handler writes out a Response from authorize, as the fetch-style one does', async () => {
    const root = await mkdtemp(join(tmpdir(), 'devnotes-connect-resp-'));
    const answer = () => {
        const h = new Headers({ 'x-why': 'session' });
        h.append('set-cookie', 'a=1; Path=/');
        h.append('set-cookie', 'b=2; Path=/');
        return new Response('sign in first', { status: 401, headers: h });
    };
    const handler = createDevNotesHandler({ root, env: {}, git: false, logger: silent, authorize: answer });
    const server = http.createServer((req, res) => handler(req, res, () => { res.writeHead(299); res.end(); }));
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    try {
        const port = server.address().port;
        const { type, bytes } = await form();
        const r = await new Promise((ok) => {
            const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: NOTE_ROUTE, agent: false, headers: {
                host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'x-dev-notes': '1', 'content-type': type, 'content-length': String(bytes.length),
            } }, (res) => { const got = []; res.on('data', (c) => got.push(c)); res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(got).toString('utf8') })); });
            req.end(bytes);
        });
        assert.equal(r.status, 401);
        assert.equal(r.body, 'sign in first');
        assert.equal(r.headers['x-why'], 'session');
        assert.deepEqual(r.headers['set-cookie'], ['a=1; Path=/', 'b=2; Path=/']);
        assert.equal(r.headers['cache-control'], 'no-store');
    } finally {
        await new Promise((ok) => server.close(ok));
        await rm(root, { recursive: true, force: true });
    }
});

describe('handleNoteRequest: the order of the questions, and the warning', () => {
    test('a caller from elsewhere gets 404 before the notes folder is looked at: no 500, nothing logged', async () => {
        const logged = [];
        const logger = { error: (...a) => logged.push(a.join(' ')), warn: (...a) => logged.push(a.join(' ')) };
        const bad = { root: '/nonexistent-root-for-test', dir: 'public/notes', forbidDirs: ['public'], env: {}, git: false, logger };
        assert.equal((await handleNoteRequest(await noteRequest(), { ...bad, remoteAddress: '192.0.2.7' })).status, 404);
        assert.equal((await handleNoteRequest(await noteRequest({ headers: { host: 'evil.test' } }), { ...bad, remoteAddress: '127.0.0.1' })).status, 404);
        assert.equal((await handleNoteRequest(await noteRequest(), { ...bad })).status, 404);
        assert.deepEqual(logged, []);
        // From this machine, the refused folder is reported (500, the reason in the log only).
        assert.equal((await handleNoteRequest(await noteRequest(), { ...bad, remoteAddress: '127.0.0.1' })).status, 500);
        assert.equal(logged.length, 1);
    });
    test('allowUnknownRemote logs a warning once (per logger), through the logger', async () => {
        const t = await tempRoot();
        try {
            const warned = [];
            const logger = { error() {}, warn: (m) => warned.push(m) };
            for (let i = 0; i < 3; i++) await handleNoteRequest(await noteRequest(), { root: t.root, env: {}, git: false, logger, allowUnknownRemote: true });
            assert.equal(warned.length, 1);
            assert.match(warned[0], /allowUnknownRemote is on.*127\.0\.0\.1/);
        } finally { await t.cleanup(); }
    });
});

describe('handleKeysRequest', () => {
    const opts = { env: {}, remoteAddress: '127.0.0.1' };
    const req = (init = {}) => new Request(`${ORIGIN}/api/dev-notes/keys`, { headers: { host: HOST }, ...init });
    test('GET: the classic key listener, as JavaScript, no-store', async () => {
        const res = await handleKeysRequest(req(), opts);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type'), /^text\/javascript/);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        const text = await res.text();
        assert.equal(text, keysScript());
        assert.match(text, /__devnotes_keys__/);
        assert.doesNotMatch(text, /^\s*(import|export)\s/m, 'a classic script, not a module');
    });
    test('the same walls as a note: another machine, a foreign Host, production, an unknown address', async () => {
        assert.equal((await handleKeysRequest(req(), { ...opts, remoteAddress: '192.0.2.1' })).status, 404);
        assert.equal((await handleKeysRequest(req({ headers: { host: 'evil.test' } }), opts)).status, 404);
        assert.equal((await handleKeysRequest(req(), { ...opts, env: { NODE_ENV: 'production' } })).status, 404);
        assert.equal((await handleKeysRequest(req(), { env: {} })).status, 404);
        assert.equal((await handleKeysRequest(req(), { env: {}, allowUnknownRemote: true })).status, 200);
        assert.equal((await handleKeysRequest(req({ method: 'POST', body: 'x' }), opts)).status, 405);
        const head = await handleKeysRequest(req({ method: 'HEAD' }), opts);
        assert.equal(head.status, 200);
        assert.equal(await head.text(), '');
    });
});
