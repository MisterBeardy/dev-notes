// The note endpoint, on a real HTTP server on 127.0.0.1: who may ask, what a note may be, the size cap both ways,
// the limits, and the notes folder never served. Requests go through node:http so every header can be set.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import http2 from 'node:http2';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
    createDevNotesHandler, requestsNotesFolder, normalizeBase, isLoopback, parseHost, hostAllowed, SOURCE, NOTE_ROUTE,
} from '../../src/node/handler.js';
import * as nodeEntry from '../../src/node/index.js';
import { isNoteName, MAX_BODY_BYTES, MAX_SHOT_BYTES } from '../../src/core/rules.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const silent = { error() {} };

/** A server with one handler; `next` answers 299 so a passed-on request is visible. */
async function serve(options = {}) {
    const root = await mkdtemp(join(tmpdir(), 'devnotes-handler-'));
    const handler = createDevNotesHandler({ root, env: {}, git: false, logger: silent, ...options });
    const server = http.createServer((req, res) => handler(req, res, () => { res.writeHead(299); res.end('next'); }));
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    const port = server.address().port;
    return {
        root, handler, port, host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`,
        notes: async () => (await readdir(handler.notesDir).catch(() => [])).filter((n) => !n.startsWith('.')).sort(),
        close: async () => { await new Promise((ok) => server.close(ok)); await rm(root, { recursive: true, force: true }); },
    };
}

/** One request. Resolves `{ status, headers, body, json }`, or `{ error }` when the connection was cut. */
function request(port, { method = 'GET', path = '/', headers = {}, body = null, chunks = null } = {}) {
    return new Promise((ok) => {
        const req = http.request({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
            const got = [];
            res.on('data', (c) => got.push(c));
            res.on('end', () => {
                const text = Buffer.concat(got).toString('utf8');
                let json = null;
                try { json = JSON.parse(text); } catch { /* not JSON */ }
                ok({ status: res.statusCode, headers: res.headers, body: text, json });
            });
            res.on('error', (error) => ok({ error }));
        });
        req.on('error', (error) => ok({ error }));
        if (chunks) {
            let i = 0;
            const pump = () => {
                while (i < chunks.count) {
                    i++;
                    if (!req.write(chunks.chunk)) { req.once('drain', pump); return; }
                }
                req.end();
            };
            pump();
        } else req.end(body ?? undefined);
    });
}

/** A multipart body as the widget sends it. */
async function form({ note = 'The cube clips the HUD', context = { path: '/play', width: 800, height: 600, dpr: 2 }, extra, shot = PNG, raw = {} } = {}) {
    const f = new FormData();
    if (note !== null) f.append('note', note);
    if (context !== null && context !== undefined) f.append('context', typeof context === 'string' ? context : JSON.stringify(context));
    if (extra !== undefined) f.append('extra', typeof extra === 'string' ? extra : JSON.stringify(extra));
    if (shot) f.append('screenshot', typeof shot === 'string' ? shot : new File([shot], 'note.png', { type: 'image/png' }));
    for (const [k, v] of Object.entries(raw)) f.append(k, v);
    const r = new Request('http://x.test/', { method: 'POST', body: f });
    return { type: r.headers.get('content-type'), bytes: Buffer.from(await r.arrayBuffer()) };
}

/** POST a note with the headers a same-origin widget sends, overridden by `headers`. */
async function post(s, { headers = {}, ...formOpts } = {}) {
    const { type, bytes } = await form(formOpts);
    return request(s.port, {
        method: 'POST', path: NOTE_ROUTE, body: bytes,
        // A header given as undefined is left out.
        headers: Object.fromEntries(Object.entries({ host: s.host, origin: s.origin, 'sec-fetch-site': 'same-origin', 'x-dev-notes': '1', 'content-type': type, 'content-length': bytes.length, ...headers }).filter(([, v]) => v !== undefined)),
    });
}

describe('a note that is kept', () => {
    let s;
    before(async () => { s = await serve(); });
    after(() => s.close());
    beforeEach(async () => { await rm(s.handler.notesDir, { recursive: true, force: true }); s.handler.limit.reset(); });

    test('200, a PNG and a JSON with one base name, the context cleaned, the source named', async () => {
        const r = await post(s, {
            note: '../../etc/passwd The cube CLIPS',
            context: { path: '/play', query: '?level=2&token=t', width: 800, height: 600, dpr: 2, errors: ['TypeError: boom'], capture: { dom: true, webgl: 1, method: 'swap' }, commit: 'forged', name: '../evil', screenshot: '../x.png' },
            extra: { level: 2, apiKey: 'k' },
        });
        assert.equal(r.status, 200, r.body);
        assert.equal(r.json.ok, true);
        assert.equal(r.json.screenshot, true);
        assert.ok(isNoteName(r.json.name));
        assert.match(r.json.name, /-etc-passwd-the-cube-clips$/);
        assert.deepEqual(await s.notes(), [`${r.json.name}.json`, `${r.json.name}.png`]);
        assert.deepEqual(await readFile(join(s.handler.notesDir, `${r.json.name}.png`)), PNG);
        const doc = JSON.parse(await readFile(join(s.handler.notesDir, `${r.json.name}.json`), 'utf8'));
        assert.equal(doc.path, '/play?level=2&token=%5Bremoved%5D');
        assert.equal(doc.commit, null);
        assert.equal(doc.screenshot, `${r.json.name}.png`);
        assert.equal(doc.username, null);
        assert.deepEqual(doc.extra, { level: 2, apiKey: '[removed]' });
        assert.deepEqual(doc.capture, { dom: true, webgl: 1, method: 'swap' });
        assert.equal(doc.source, SOURCE);
        assert.match(SOURCE, /^@misterbeardy\/dev-notes@\d+\.\d+\.\d+/);
        assert.equal(r.headers['cache-control'], 'no-store');
        assert.equal(r.headers['x-content-type-options'], 'nosniff');
    });
    test('no picture: kept as a JSON alone', async () => {
        const r = await post(s, { shot: null, context: { screenshotError: 'the browser made no picture' } });
        assert.equal(r.status, 200);
        assert.equal(r.json.screenshot, false);
        assert.equal((await s.notes()).length, 1);
    });
    test('Sec-Fetch-Site may be missing (an older browser); Origin may not', async () => {
        assert.equal((await post(s, { headers: { 'sec-fetch-site': undefined } })).status, 200);
        const { type, bytes } = await form();
        const r = await request(s.port, { method: 'POST', path: NOTE_ROUTE, body: bytes, headers: { host: s.host, origin: s.origin, 'x-dev-notes': '1', 'content-type': type } });
        assert.equal(r.status, 200);
    });
});

describe('who may ask', () => {
    let s;
    before(async () => { s = await serve(); });
    after(() => s.close());
    beforeEach(async () => { await rm(s.handler.notesDir, { recursive: true, force: true }); s.handler.limit.reset(); });

    test('another site, a null or missing Origin, another scheme or port: 403, nothing kept', async () => {
        for (const origin of ['http://evil.test', 'null', '', `https://127.0.0.1:${s.port}`, `http://127.0.0.1:${s.port + 1}`, `http://localhost:${s.port}`, `http://127.0.0.1:${s.port}/path`, `http://u:p@127.0.0.1:${s.port}`]) {
            const r = await post(s, { headers: { origin } });
            assert.equal(r.status, 403, origin);
            assert.match(r.json.error, /did not come from a page of this site/);
        }
        const { type, bytes } = await form();
        const r = await request(s.port, { method: 'POST', path: NOTE_ROUTE, body: bytes, headers: { host: s.host, 'x-dev-notes': '1', 'content-type': type } });
        assert.equal(r.status, 403);
        assert.deepEqual(await s.notes(), []);
    });
    test('Sec-Fetch-Site other than same-origin: 403', async () => {
        for (const site of ['cross-site', 'same-site', 'none']) assert.equal((await post(s, { headers: { 'sec-fetch-site': site } })).status, 403, site);
    });
    test('no X-Dev-Notes header, or another value: 403', async () => {
        assert.equal((await post(s, { headers: { 'x-dev-notes': '0' } })).status, 403);
        assert.equal((await post(s, { headers: { 'x-dev-notes': 'true' } })).status, 403);
        const { type, bytes } = await form();
        const r = await request(s.port, { method: 'POST', path: NOTE_ROUTE, body: bytes, headers: { host: s.host, origin: s.origin, 'content-type': type } });
        assert.equal(r.status, 403);
        assert.deepEqual(await s.notes(), []);
    });
    test('a Host that is not local (DNS rebinding), or not a host at all: 404, on every /__devnotes/ route', async () => {
        for (const host of ['evil.test', `evil.test:${s.port}`, `localhost.evil.test:${s.port}`, `127.0.0.1.evil.test`, '[::1', `127.0.0.1:${s.port}:1`, '127.0.0.1:99999', 'a b', '[evil]']) {
            const r = await post(s, { headers: { host, origin: `http://${host}` } });
            assert.equal(r.status, 404, host);
            assert.equal(r.body, 'Not found.');
            assert.equal((await request(s.port, { path: '/__devnotes/widget.js', headers: { host } })).status, 404, host);
        }
        assert.deepEqual(await s.notes(), []);
    });
    test('localhost, *.localhost and [::1] are local names', async () => {
        for (const host of [`localhost:${s.port}`, `game.localhost:${s.port}`, `[::1]:${s.port}`, `LOCALHOST:${s.port}`]) {
            const r = await post(s, { headers: { host, origin: `http://${host.toLowerCase()}` } });
            assert.equal(r.status, 200, `${host}: ${r.body}`);
        }
    });
    test('a caller that is not this machine: 404 (read through the test hook)', async () => {
        for (const [addr, want] of [['10.0.0.5', 404], ['::ffff:10.0.0.5', 404], ['172.16.0.9', 404], ['fe80::1', 404], [undefined, 404], ['::ffff:127.0.0.1', 200], ['::1', 200], ['127.0.0.2', 200]]) {
            const t = await serve({ remoteAddressOf: () => addr });
            try {
                const r = await post(t);
                assert.equal(r.status, want, String(addr));
            } finally { await t.close(); }
        }
    });
});

describe('allowedHosts', () => {
    test('a named host and a .domain entry are taken; Vite\'s `true` is not', async () => {
        const s = await serve({ allowedHosts: ['game.test', '.example.test'] });
        try {
            for (const host of ['game.test', 'example.test', 'dev.example.test']) {
                assert.equal((await post(s, { headers: { host: `${host}:${s.port}`, origin: `http://${host}:${s.port}` } })).status, 200, host);
            }
            for (const host of ['other.test', 'game.test.evil', 'notexample.test']) {
                assert.equal((await post(s, { headers: { host: `${host}:${s.port}`, origin: `http://${host}:${s.port}` } })).status, 404, host);
            }
        } finally { await s.close(); }
        const t = await serve({ allowedHosts: true });
        try {
            assert.equal((await post(t, { headers: { host: `evil.test:${t.port}`, origin: `http://evil.test:${t.port}` } })).status, 404);
        } finally { await t.close(); }
    });
});

describe('what a note may be', () => {
    let s;
    before(async () => { s = await serve(); });
    after(() => s.close());
    beforeEach(async () => { await rm(s.handler.notesDir, { recursive: true, force: true }); s.handler.limit.reset(); });

    test('not multipart: 415', async () => {
        for (const type of ['application/json', 'application/x-www-form-urlencoded', 'text/plain', 'multipart/form-data']) {
            const r = await request(s.port, { method: 'POST', path: NOTE_ROUTE, body: 'note=x', headers: { host: s.host, origin: s.origin, 'x-dev-notes': '1', 'content-type': type } });
            assert.equal(r.status, 415, type);
        }
    });
    test('a multipart body that does not parse: 400', async () => {
        const r = await request(s.port, { method: 'POST', path: NOTE_ROUTE, body: 'garbage', headers: { host: s.host, origin: s.origin, 'x-dev-notes': '1', 'content-type': 'multipart/form-data; boundary=zzz' } });
        assert.equal(r.status, 400);
    });
    test('no text, or text over 2000 characters: 400', async () => {
        assert.equal((await post(s, { note: '   ' })).status, 400);
        assert.equal((await post(s, { note: null })).status, 400);
        const r = await post(s, { note: 'x'.repeat(2001) });
        assert.equal(r.status, 400);
        assert.match(r.json.error, /2000/);
    });
    test('a note sent as a file: 400', async () => {
        assert.equal((await post(s, { note: null, raw: { note: new File(['x'], 'n.txt') } })).status, 400);
    });
    test('a context too long or not JSON, an extra too long or not JSON: 400', async () => {
        assert.equal((await post(s, { context: 'x'.repeat(40 * 1024) })).status, 400);
        assert.equal((await post(s, { context: '{not json' })).status, 400);
        const r = await post(s, { extra: JSON.stringify({ a: 'y'.repeat(9000) }) });
        assert.equal(r.status, 400);
        assert.match(r.json.error, /from the game/);
        assert.equal((await post(s, { extra: '{nope' })).status, 400);
        assert.deepEqual(await s.notes(), []);
    });
    test('a picture that is not a PNG: 400', async () => {
        assert.equal((await post(s, { shot: Buffer.from('<svg onload="x()"></svg>'.padEnd(64)) })).status, 400);
        assert.equal((await post(s, { shot: 'iVBORw0KGgo=' })).status, 400);
        assert.deepEqual(await s.notes(), []);
    });
    test('a picture over 5 MB inside a body under the cap: 413 by the part', async () => {
        const big = Buffer.concat([PNG, Buffer.alloc(MAX_SHOT_BYTES)]);
        const r = await post(s, { shot: big });
        assert.equal(r.status, 413);
        assert.match(r.json.error, /5 MB/);
        assert.deepEqual(await s.notes(), []);
    });
    test('a declared body over the cap: 413 before any of it is read, and the connection closed', async () => {
        const r = await new Promise((ok) => {
            const req = http.request({ host: '127.0.0.1', port: s.port, method: 'POST', path: NOTE_ROUTE, agent: false, headers: {
                host: s.host, origin: s.origin, 'x-dev-notes': '1', 'content-type': 'multipart/form-data; boundary=zzz', 'content-length': String(MAX_BODY_BYTES + 1),
            } }, (res) => { res.resume(); res.on('end', () => ok({ status: res.statusCode, headers: res.headers })); });
            req.on('error', (error) => ok({ error }));
            req.flushHeaders();
        });
        assert.equal(r.status, 413);
        assert.equal(r.headers.connection, 'close');
        assert.deepEqual(await s.notes(), []);
    });
    test('a body with no length that grows past the cap: counted, refused (413 or the connection cut), nothing kept', async () => {
        const chunk = Buffer.alloc(256 * 1024, 0x61);
        const count = Math.ceil(MAX_BODY_BYTES / chunk.length) + 8;
        const r = await request(s.port, { method: 'POST', path: NOTE_ROUTE, chunks: { chunk, count }, headers: {
            host: s.host, origin: s.origin, 'x-dev-notes': '1', 'content-type': 'multipart/form-data; boundary=zzz', 'transfer-encoding': 'chunked',
        } });
        if (r.error) assert.match(String(r.error.code), /ECONNRESET|EPIPE/);
        else assert.equal(r.status, 413);
        assert.deepEqual(await s.notes(), []);
    });
    test('a Content-Length that is not a number: 400', async () => {
        // Node's own parser refuses most; one with a sign gets as far as us in some versions. Either way it is refused.
        const r = await request(s.port, { method: 'POST', path: NOTE_ROUTE, body: '', headers: { host: s.host, origin: s.origin, 'x-dev-notes': '1', 'content-type': 'multipart/form-data; boundary=z', 'content-length': '+0' } });
        assert.ok(r.error || r.status === 400, JSON.stringify(r.status));
    });
});

describe('a caller that goes away', () => {
    test('an upload dropped half-way settles the handler, keeps nothing, and leaves the server working', async () => {
        const root = await mkdtemp(join(tmpdir(), 'devnotes-handler-'));
        const handler = createDevNotesHandler({ root, env: {}, git: false, logger: silent });
        const running = [];
        const server = http.createServer((req, res) => { const p = handler(req, res, () => res.end()); if (p) running.push(p); });
        await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
        const { port } = server.address();
        try {
            const host = `127.0.0.1:${port}`;
            await new Promise((ok) => {
                const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: NOTE_ROUTE, agent: false, headers: {
                    host, origin: `http://${host}`, 'x-dev-notes': '1', 'content-type': 'multipart/form-data; boundary=zzz', 'content-length': '100000',
                } });
                req.on('error', () => ok());
                req.write(Buffer.alloc(1000, 0x61), () => setTimeout(() => { req.destroy(); ok(); }, 50));
            });
            for (let i = 0; i < 50 && !running.length; i++) await new Promise((ok) => setTimeout(ok, 10));
            assert.equal(running.length, 1);
            const settled = await Promise.race([running[0].then(() => 'settled'), new Promise((ok) => setTimeout(() => ok('still waiting'), 2000))]);
            assert.equal(settled, 'settled');
            assert.deepEqual((await readdir(handler.notesDir).catch(() => [])), []);
            const { type, bytes } = await form();
            const r = await request(port, { method: 'POST', path: NOTE_ROUTE, body: bytes, headers: { host, origin: `http://${host}`, 'x-dev-notes': '1', 'content-type': type } });
            assert.equal(r.status, 200);
        } finally {
            await new Promise((ok) => server.close(ok));
            await rm(root, { recursive: true, force: true });
        }
    });
});

describe('HTTP/2 (Vite serves https that way)', () => {
    /** An HTTP/2 server with the handler, cleartext (h2c) or over TLS with a self-signed certificate made for it. */
    async function serveH2({ tls = false, ...options } = {}) {
        const root = await mkdtemp(join(tmpdir(), 'devnotes-h2-'));
        const handler = createDevNotesHandler({ root, env: {}, git: false, logger: silent, ...options });
        const onRequest = (req, res) => handler(req, res, () => { res.writeHead(299); res.end(); });
        let server;
        let ca = null;
        if (tls) {
            execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
                '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', join(root, 'key.pem'), '-out', join(root, 'cert.pem')], { stdio: 'pipe' });
            ca = await readFile(join(root, 'cert.pem'));
            server = http2.createSecureServer({ key: await readFile(join(root, 'key.pem')), cert: ca, allowHTTP1: false }, onRequest);
        } else server = http2.createServer(onRequest);
        await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
        const port = server.address().port;
        const scheme = tls ? 'https' : 'http';
        const authority = `127.0.0.1:${port}`;
        const session = http2.connect(`${scheme}://${authority}`, tls ? { ca } : {});
        session.on('error', () => {});
        /** One stream: resolves `{ status, headers, body, json }`, or `{ error }`. */
        const send = (headers, body = null, { chunks = null, open = false } = {}) => new Promise((ok) => {
            const st = session.request({ ':method': 'POST', ':path': NOTE_ROUTE, ...headers });
            const got = [];
            let head = null;
            st.on('response', (h) => { head = h; });
            st.on('data', (c) => got.push(c));
            st.on('end', () => {
                if (!st.closed) st.close();
                const text = Buffer.concat(got).toString('utf8');
                let json = null;
                try { json = JSON.parse(text); } catch { /* not JSON */ }
                ok({ status: head?.[':status'], headers: head, body: text, json });
            });
            st.on('error', (error) => ok(head ? { status: head[':status'], headers: head } : { error }));
            if (chunks) {
                let i = 0;
                const pump = () => { while (i < chunks.count) { i++; if (!st.write(chunks.chunk)) { st.once('drain', pump); return; } } st.end(); };
                pump();
            } else if (!open) st.end(body ?? undefined);
        });
        return {
            handler, port, authority, origin: `${scheme}://${authority}`, send, session,
            close: async () => { session.destroy(); await new Promise((ok) => server.close(ok)); await rm(root, { recursive: true, force: true }); },
        };
    }
    const noteHeaders = (s, type, extra = {}) => ({ origin: s.origin, 'sec-fetch-site': 'same-origin', 'x-dev-notes': '1', 'content-type': type, ...extra });

    test('h2c: the Host is read from :authority; a note is kept; a wrong origin or authority is refused', async () => {
        const s = await serveH2();
        try {
            const { type, bytes } = await form();
            const r = await s.send(noteHeaders(s, type), bytes);
            assert.equal(r.status, 200, r.body);
            assert.ok(isNoteName(r.json.name));
            assert.equal(r.headers['cache-control'], 'no-store');
            assert.equal((await s.send(noteHeaders(s, type, { origin: 'http://evil.test' }), bytes)).status, 403);
            assert.equal((await s.send(noteHeaders(s, type, { ':authority': `evil.test:${s.port}`, origin: `http://evil.test:${s.port}` }), bytes)).status, 404);
            assert.equal((await s.send(noteHeaders(s, type, { origin: `https://${s.authority}` }), bytes)).status, 403);
        } finally { await s.close(); }
    });
    test('h2c: too large, declared or counted: 413 with no Connection header, and the session keeps working', async () => {
        const s = await serveH2();
        try {
            const r = await s.send(noteHeaders(s, 'multipart/form-data; boundary=z', { 'content-length': String(MAX_BODY_BYTES + 1) }), null, { open: true });
            assert.equal(r.status, 413, JSON.stringify(r.error?.code ?? r));
            assert.equal(r.headers.connection, undefined);
            const chunk = Buffer.alloc(256 * 1024, 0x61);
            const c = await s.send(noteHeaders(s, 'multipart/form-data; boundary=z'), null, { chunks: { chunk, count: Math.ceil(MAX_BODY_BYTES / chunk.length) + 8 } });
            assert.equal(c.status, 413);
            assert.deepEqual((await readdir(s.handler.notesDir).catch(() => [])), []);
            const { type, bytes } = await form();
            assert.equal((await s.send(noteHeaders(s, type), bytes)).status, 200);
        } finally { await s.close(); }
    });
    test('over TLS (as `vite --https` serves): the scheme is https from the socket, and an http Origin is refused', async (t) => {
        try { execFileSync('openssl', ['version'], { stdio: 'pipe' }); } catch { t.skip('no openssl to make a certificate'); return; }
        const s = await serveH2({ tls: true });
        try {
            const { type, bytes } = await form();
            const r = await s.send(noteHeaders(s, type), bytes);
            assert.equal(r.status, 200, r.body);
            assert.equal((await s.send(noteHeaders(s, type, { origin: `http://${s.authority}` }), bytes)).status, 403);
        } finally { await s.close(); }
    });
});

describe('the limits', () => {
    test('the hourly limit counts only notes that were kept', async () => {
        const s = await serve({ perHour: 2 });
        try {
            for (let i = 0; i < 3; i++) assert.equal((await post(s, { note: '' })).status, 400);
            assert.equal((await post(s, { headers: { origin: 'http://evil.test' } })).status, 403);
            assert.equal((await post(s)).status, 200);
            assert.equal((await post(s)).status, 200);
            const r = await post(s);
            assert.equal(r.status, 429);
            assert.match(r.json.error, /2 notes this hour/);
            assert.equal((await s.notes()).filter((n) => n.endsWith('.json')).length, 2);
        } finally { await s.close(); }
    });
    test('a full folder: 507, and nothing deleted', async () => {
        const s = await serve({ maxNotes: 1 });
        try {
            assert.equal((await post(s)).status, 200);
            const r = await post(s);
            assert.equal(r.status, 507);
            assert.match(r.json.error, /^1 notes are waiting/);
            assert.equal((await s.notes()).length, 2);
        } finally { await s.close(); }
    });
    test('the commit and a dirty tree come from the git hook, never the page', async () => {
        const s = await serve({ git: async () => ({ commit: 'abc1234', dirty: true }) });
        try {
            const r = await post(s, { context: { commit: 'forged', commitDirty: false } });
            const doc = JSON.parse(await readFile(join(s.handler.notesDir, `${r.json.name}.json`), 'utf8'));
            assert.equal(doc.commit, 'abc1234');
            assert.equal(doc.commitDirty, true);
        } finally { await s.close(); }
        const t = await serve({ git: async () => { throw new Error('no git'); }, username: 'op' });
        try {
            const r = await post(t);
            assert.equal(r.status, 200);
            const doc = JSON.parse(await readFile(join(t.handler.notesDir, `${r.json.name}.json`), 'utf8'));
            assert.equal(doc.commit, null);
            assert.equal(doc.commitDirty, null);
            assert.equal(doc.username, 'op');
        } finally { await t.close(); }
    });
    test('a folder that cannot be written: 500 with a fixed sentence', async () => {
        const s = await serve();
        try {
            await mkdir(join(s.root, 'elsewhere'));
            await symlink(join(s.root, 'elsewhere'), s.handler.notesDir);
            const r = await post(s);
            assert.equal(r.status, 500);
            assert.equal(r.json.error, 'The note could not be saved. Try again in a moment.');
            assert.deepEqual(await readdir(join(s.root, 'elsewhere')), []);
        } finally { await s.close(); }
    });
});

describe('routes', () => {
    let s;
    before(async () => {
        s = await serve({ assets: {
            '/__devnotes/widget.js': { type: 'text/javascript; charset=utf-8', body: 'export const x = 1;' },
            '/__devnotes/note': { type: 'text/plain', body: 'must never shadow the note route' },
            '/elsewhere.js': { type: 'text/javascript', body: 'not under the prefix' },
        } });
    });
    after(() => s.close());

    test('an asset from the fixed map: 200, no-store, nosniff, its type; HEAD too', async () => {
        const r = await request(s.port, { path: '/__devnotes/widget.js?v=1', headers: { host: s.host } });
        assert.equal(r.status, 200);
        assert.equal(r.body, 'export const x = 1;');
        assert.equal(r.headers['content-type'], 'text/javascript; charset=utf-8');
        assert.equal(r.headers['cache-control'], 'no-store');
        assert.equal(r.headers['x-content-type-options'], 'nosniff');
        const h = await request(s.port, { method: 'HEAD', path: '/__devnotes/widget.js', headers: { host: s.host } });
        assert.equal(h.status, 200);
    });
    test('anything else under /__devnotes/ is 404, never a file looked up by name', async () => {
        for (const path of ['/__devnotes/other.js', '/__devnotes/../package.json', '/__devnotes/%2e%2e/package.json', '/__devnotes/', '/__devnotes/notes']) {
            const r = await request(s.port, { path, headers: { host: s.host } });
            assert.equal(r.status, 404, path);
            assert.equal(r.headers['cache-control'], 'no-store');
        }
        assert.equal((await request(s.port, { method: 'POST', path: '/__devnotes/widget.js', headers: { host: s.host } })).status, 404);
    });
    test('the note route takes only POST', async () => {
        const r = await request(s.port, { path: NOTE_ROUTE, headers: { host: s.host } });
        assert.equal(r.status, 405);
        assert.equal(r.headers.allow, 'POST');
    });
    test('the rest of the site is passed on', async () => {
        for (const path of ['/', '/src/main.js', '/assets/50%25off.png', '/elsewhere.js', '/__devnotesX/note', '/notes/x.json']) {
            assert.equal((await request(s.port, { path, headers: { host: s.host } })).status, 299, path);
        }
    });
});

describe('the notes folder is never served', () => {
    let s;
    before(async () => {
        s = await serve({ dir: 'Game-Notes' });
        await mkdir(s.handler.notesDir, { recursive: true });
        await writeFile(join(s.handler.notesDir, '20261217-100000-000-a.json'), '{"note":"secret"}');
    });
    after(() => s.close());

    test('by any spelling of its path: 404, from any caller and any Host', async () => {
        const abs = s.handler.notesDir;
        const real = realpathSync(abs);
        const paths = [
            '/Game-Notes/20261217-100000-000-a.json', '/game-notes/20261217-100000-000-a.json', '/GAME-NOTES/', '/Game-Notes',
            '/%47ame-Notes/20261217-100000-000-a.json', '/Game%2DNotes/x', '/%2547ame-Notes/x', '//Game-Notes/x', '/./Game-Notes/x',
            '/src/../Game-Notes/x', '/Game-Notes/x?import', '/Game-Notes/x?raw', '/Game-Notes/x?url', '/Game-Notes/x#h',
            `/@fs${abs}/20261217-100000-000-a.json`, `/@fs${real}/x`, `/@fs/${real.toUpperCase()}/x`, `/@id${abs}/x`,
            '/%47ame-Notes/%ZZ/../20261217-100000-000-a.json', '/%2edevnotes/%ZZ/../x.json',
            '/.devnotes/x.json', '/.DevNotes/x', '/%2edevnotes/x', '/sub/.devnotes/x', '/public/.devnotes/x?raw',
        ];
        for (const path of paths) {
            const r = await request(s.port, { path, headers: { host: 'evil.test' } });
            assert.equal(r.status, 404, path);
            assert.doesNotMatch(r.body, /secret/);
        }
    });
    test('the same rule, without a server (paths node:http would not send)', () => {
        const where = { root: '/app', notesDir: '/app/Game-Notes' };
        for (const p of ['/%47ame-Notes/%ZZ/../20261217-100000-000-a.json', '/%2edevnotes/%ZZ/../x.json', '/x/%ZZ', '/%E0%A4%A/Game-Notes/x',
            '/%2525252547ame-Notes/x', '\\Game-Notes\\x', '/Game-Notes\\..\\Game-Notes/x', 'http://evil.test/Game-Notes/x', '/%252e%252edevnotes/../.devnotes/x', '/src/%2e%2e/Game-Notes/x', '/@fs/app/game-notes/x']) {
            assert.equal(requestsNotesFolder(p, where), true, p);
        }
        for (const p of ['/', '/src/main.js', '/assets/50%25off.png', '/assets/100%25.png', '/Game-Notes-old/x', '/Game', '/notes/x', '/@fs/elsewhere/Game-Notes/x', '/.devnotesX/x']) {
            assert.equal(requestsNotesFolder(p, where), false, p);
        }
        // A notes folder outside the project is still matched through /@fs/.
        assert.equal(requestsNotesFolder('/@fs/srv/notes/x', { root: '/app', notesDir: '/srv/notes' }), true);
        assert.equal(requestsNotesFolder('/srv/notes/x', { root: '/app', notesDir: '/srv/notes' }), false);
    });
});

describe('a site with a base path', () => {
    test('the routes are under the base; the notes folder is refused with and without it; the rest is passed on', async () => {
        const s = await serve({ base: '/game', dir: 'Game-Notes', assets: { '/__devnotes/widget.js': { type: 'text/javascript', body: 'x' } } });
        try {
            await mkdir(s.handler.notesDir, { recursive: true });
            await writeFile(join(s.handler.notesDir, '20261217-100000-000-a.json'), '{"note":"secret"}');
            assert.equal((await request(s.port, { path: '/game/__devnotes/widget.js', headers: { host: s.host } })).status, 200);
            assert.equal((await request(s.port, { path: '/__devnotes/widget.js', headers: { host: s.host } })).status, 299);
            const { type, bytes } = await form();
            const r = await request(s.port, { method: 'POST', path: '/game/__devnotes/note', body: bytes, headers: { host: s.host, origin: s.origin, 'x-dev-notes': '1', 'content-type': type } });
            assert.equal(r.status, 200, r.body);
            for (const path of ['/game/Game-Notes/20261217-100000-000-a.json', '/game/%47ame-notes/x', '/game/.devnotes/x', '/Game-Notes/x', '/game//Game-Notes/x']) {
                assert.equal((await request(s.port, { path, headers: { host: s.host } })).status, 404, path);
            }
            for (const path of ['/game/', '/game/src/main.js', '/game/assets/50%25off.png', '/other']) {
                assert.equal((await request(s.port, { path, headers: { host: s.host } })).status, 299, path);
            }
        } finally { await s.close(); }
    });
    test('normalizeBase', () => {
        assert.equal(normalizeBase('/'), '/');
        assert.equal(normalizeBase('/game'), '/game/');
        assert.equal(normalizeBase('/game/'), '/game/');
        for (const b of ['./', '', 'https://cdn.example.test/x/', '//cdn', null]) assert.equal(normalizeBase(b), '/', String(b));
    });
});

describe('the pieces', () => {
    test('isLoopback', () => {
        for (const a of ['127.0.0.1', '127.255.0.9', '::1', '::ffff:127.0.0.1', '::FFFF:127.0.0.1', '0:0:0:0:0:0:0:1']) assert.equal(isLoopback(a), true, a);
        for (const a of ['10.0.0.1', '::ffff:10.0.0.1', '128.0.0.1', '127.0.0.256', '::2', '', null, 'localhost']) assert.equal(isLoopback(a), false, String(a));
    });
    test('parseHost: port and brackets', () => {
        assert.deepEqual(parseHost('LocalHost:5173'), { hostname: 'localhost', port: 5173 });
        assert.deepEqual(parseHost('[::1]:5173'), { hostname: '[::1]', port: 5173 });
        assert.deepEqual(parseHost('[::1]'), { hostname: '[::1]', port: null });
        assert.deepEqual(parseHost('127.0.0.1'), { hostname: '127.0.0.1', port: null });
        for (const h of ['', null, '::1', '[::1', '[::1]x', 'a:b', 'host:0', 'host:70000', 'a_b', '-a', 'a..b', 'x'.repeat(300)]) assert.equal(parseHost(h), null, String(h));
    });
    test('hostAllowed', () => {
        assert.equal(hostAllowed('localhost'), true);
        assert.equal(hostAllowed('a.localhost'), true);
        assert.equal(hostAllowed('localhost.evil'), false);
        assert.equal(hostAllowed('127.0.0.2'), false);
        assert.equal(hostAllowed('box.lan', ['BOX.lan']), true);
        assert.equal(hostAllowed('x.box.lan', ['.box.lan']), true);
        assert.equal(hostAllowed('evilbox.lan', ['.box.lan']), false);
        assert.equal(hostAllowed('evil.test', true), false);
        assert.equal(hostAllowed('', ['']), false);
    });
    test('a notes folder that is a link: the handler is not made', async () => {
        const root = await mkdtemp(join(tmpdir(), 'devnotes-handler-'));
        try {
            await mkdir(join(root, 'elsewhere'));
            await symlink(join(root, 'elsewhere'), join(root, '.devnotes'));
            assert.throws(() => createDevNotesHandler({ root, env: {} }), /symbolic link/);
            assert.throws(() => createDevNotesHandler({ root, env: {}, dir: 'public/n', forbidDirs: ['public'] }), /could be served/);
        } finally { await rm(root, { recursive: true, force: true }); }
    });
    test('./node exports what the plan names', () => {
        assert.deepEqual(Object.keys(nodeEntry).sort(), ['FolderFull', 'NotesDirRefused', 'createDevNotesHandler', 'createNoteRequestHandler', 'handleKeysRequest', 'handleNoteRequest', 'keysScript', 'listNotes', 'resolveNotesDir', 'saveNote']);
    });
});
