// The Vite plugin, against a real Vite (createServer, build, preview) in node. Runs against `vite` (8) by default;
// DEVNOTES_VITE=vite7 or vite6 runs the same tests against those (npm aliases in devDependencies; CI runs all three).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import devNotes, { VITE_DENY_DEFAULTS, DENY_NOTES, NOOP_ATTACH, ensureGitignore, denyFor } from '../../src/vite/plugin.js';
import * as shim from '../../src/attach.js';
import { findMarkers } from '../../src/core/markers.js';

const VITE = process.env.DEVNOTES_VITE || 'vite';
const vite = await import(VITE);
const REPO = resolve(fileURLToPath(new URL('../../', import.meta.url)));

const quiet = () => {
    const lines = { info: [], warn: [], error: [] };
    return {
        lines,
        info: (m) => lines.info.push(m), warn: (m) => lines.warn.push(m), warnOnce: (m) => lines.warn.push(m),
        error: (m) => lines.error.push(m), clearScreen() {}, hasErrorLogged: () => false, hasWarned: false,
    };
};

/** A tiny project: index.html, a main module that attaches, and this package linked into node_modules. */
async function project({ main = "import { attach } from '@misterbeardy/dev-notes/attach';\nattach({});\nconsole.log('game');\n", html = null, extra = {} } = {}) {
    // The real path: on macOS the temp folder is reached through a link (/var -> /private/var), which Vite 6 and 7's
    // HTML step cannot build from.
    const root = await realpath(await mkdtemp(join(tmpdir(), 'devnotes-vite-')));
    await mkdir(join(root, 'node_modules', '@misterbeardy'), { recursive: true });
    await symlink(REPO, join(root, 'node_modules', '@misterbeardy', 'dev-notes'), 'dir');
    await writeFile(join(root, 'index.html'), html ?? '<!doctype html><html><head><title>Game</title><script>window.gameFirst = 1</script></head><body><script type="module" src="/main.js"></script></body></html>\n');
    await writeFile(join(root, 'main.js'), main);
    for (const [name, body] of Object.entries(extra)) { await mkdir(join(root, name, '..'), { recursive: true }); await writeFile(join(root, name), body); }
    return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

async function serve(root, { plugin = {}, config = {}, mode } = {}) {
    const logger = quiet();
    const server = await vite.createServer({
        root, configFile: false, logLevel: 'silent', customLogger: logger, mode,
        plugins: [devNotes({ git: false, ...plugin })],
        server: { host: '127.0.0.1', port: 0, strictPort: false, ws: false, ...(config.server || {}) },
        optimizeDeps: { noDiscovery: true, include: [] },
        ...Object.fromEntries(Object.entries(config).filter(([k]) => k !== 'server')),
    });
    await server.listen();
    const port = server.httpServer.address().port;
    // Closed only once Vite is idle: after it answers `GET /` it pre-transforms the page's module scripts in the
    // background, and Vite 6 and 7 closed in the middle of that leave an esbuild request that never settles, so the
    // test process never exits (it hung CI's vite6 job, and locally under load).
    const close = async () => { await server.waitForRequestsIdle?.(); await server.close(); };
    return { server, port, host: `127.0.0.1:${port}`, logger, close };
}

function get(port, path, headers = {}) {
    return new Promise((ok) => {
        const req = http.request({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}`, ...headers }, agent: false }, (res) => {
            const got = [];
            res.on('data', (c) => got.push(c));
            res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(got).toString('utf8') }));
        });
        req.on('error', (error) => ok({ error }));
        req.end();
    });
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
async function postNote(port, path = '/__devnotes/note') {
    const f = new FormData();
    f.append('note', 'The cube clips the wall');
    f.append('context', JSON.stringify({ path: '/' }));
    f.append('screenshot', new File([PNG], 'n.png', { type: 'image/png' }));
    const r = new Request('http://x.test/', { method: 'POST', body: f });
    const body = Buffer.from(await r.arrayBuffer());
    return new Promise((ok) => {
        const req = http.request({ host: '127.0.0.1', port, method: 'POST', path, agent: false, headers: {
            host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'x-dev-notes': '1', 'content-type': r.headers.get('content-type'), 'content-length': body.length,
        } }, (res) => {
            const got = [];
            res.on('data', (c) => got.push(c));
            res.on('end', () => { const t = Buffer.concat(got).toString('utf8'); let json = null; try { json = JSON.parse(t); } catch { /* */ } ok({ status: res.statusCode, json, body: t }); });
        });
        req.on('error', (error) => ok({ error }));
        req.end(body);
    });
}

const silenceBuild = { logLevel: 'silent', configFile: false };

describe(`under vite (${VITE} ${vite.version})`, () => {
    let p; let s;
    before(async () => { p = await project(); s = await serve(p.root); });
    after(async () => { await s.close(); await p.cleanup(); });

    test('the key listener, then the widget, first in <head>, before the page\'s own script', async () => {
        const r = await get(s.port, '/');
        assert.equal(r.status, 200);
        const keys = r.body.indexOf('<script src="/__devnotes/keys.js"></script>');
        const widget = r.body.indexOf('<script type="module" src="/__devnotes/widget.js"></script>');
        const own = r.body.indexOf('window.gameFirst');
        assert.ok(keys > 0 && widget > keys && own > widget, r.body);
        assert.ok(r.body.indexOf('<head>') < keys);
    });
    test('the widget\'s files are served, keys.js with the config first; no-store', async () => {
        const k = await get(s.port, '/__devnotes/keys.js');
        assert.equal(k.status, 200);
        assert.match(k.body, /^globalThis\.__devnotes_config__ = \{"endpoint":"\/__devnotes\/note"/);
        assert.match(k.headers['content-type'], /javascript/);
        assert.equal(k.headers['cache-control'], 'no-store');
        const w = await get(s.port, '/__devnotes/widget.js');
        assert.equal(w.status, 200);
        assert.ok(w.body.includes('__devnotes_widget__'));
        assert.ok(w.body.includes('modern-screenshot'));
    });
    test('the box\'s look (corner, toast, placeholder, accent) reaches the widget\'s config; strings only, none by default', async () => {
        const config = (body) => JSON.parse(body.match(/^globalThis\.__devnotes_config__ = (\{.*\});$/m)[1]);
        const plain = config((await get(s.port, '/__devnotes/keys.js')).body);
        for (const k of ['corner', 'toast', 'placeholder', 'accent', 'accentText']) assert.equal(k in plain, false, k);
        const s2 = await serve(p.root, { plugin: { corner: 'top-right', toast: 'corner', placeholder: 'Which tile is wrong?', accent: '#2563eb', accentText: 4 } });
        try {
            const c = config((await get(s2.port, '/__devnotes/keys.js')).body);
            assert.equal(c.corner, 'top-right');
            assert.equal(c.toast, 'corner');
            assert.equal(c.placeholder, 'Which tile is wrong?');
            assert.equal(c.accent, '#2563eb');
            assert.equal('accentText' in c, false);
        } finally { await s2.close(); }
    });
    test('a note sent to the dev server is kept in .devnotes/, and added to .gitignore', async () => {
        const r = await postNote(s.port);
        assert.equal(r.status, 200, r.body);
        const files = await readdir(join(p.root, '.devnotes'));
        assert.deepEqual(files.sort(), [`${r.json.name}.json`, `${r.json.name}.png`]);
        assert.match(await readFile(join(p.root, '.gitignore'), 'utf8'), /^\/\.devnotes\/$/m);
    });
    test('the notes folder is never served, through any of Vite\'s doors', async () => {
        const r = await postNote(s.port);
        const name = `${r.json.name}.json`;
        for (const path of [`/.devnotes/${name}`, `/.devnotes/${name}?raw`, `/.devnotes/${name}?import`, `/.devnotes/${name}?url`, `/%2edevnotes/${name}`,
            `/.DEVNOTES/${name}`, `/@fs${p.root}/.devnotes/${name}`, `/@fs${p.root}/.devnotes/${name}?raw`, `//.devnotes/${name}`, `/./.devnotes/${name}`,
            `/x/%ZZ/../.devnotes/${name}`]) {
            const g = await get(s.port, path);
            assert.notEqual(g.status, 200, path);
            assert.doesNotMatch(g.body, /The cube clips the wall/, path);
        }
    });
    test('server.fs.deny keeps every default of this Vite and adds the notes folder', async () => {
        const plain = await vite.resolveConfig({ root: p.root, configFile: false, logLevel: 'silent' }, 'serve', 'development');
        const ours = s.server.config.server.fs.deny;
        for (const d of plain.server.fs.deny) assert.ok(ours.includes(d), `${d} kept`);
        assert.ok(ours.includes(DENY_NOTES));
        for (const d of VITE_DENY_DEFAULTS) assert.ok(ours.includes(d));
    });
    test('the rest of the site is still Vite\'s', async () => {
        assert.equal((await get(s.port, '/main.js')).status, 200);
        // Not ours to answer: Vite's own handling (its fallback page here), never the endpoint's "Not found.".
        assert.notEqual((await get(s.port, '/assets/50%25off.png')).body, 'Not found.');
    });
    test('Vite logged no warning or error about the widget\'s files (it never tried to load them as the app\'s)', () => {
        assert.deepEqual([...s.logger.lines.warn, ...s.logger.lines.error].filter((l) => /devnotes/i.test(l)), []);
    });
    test('another Host is refused by the endpoint', async () => {
        const r = await get(s.port, '/__devnotes/keys.js', { host: 'evil.test' });
        assert.notEqual(r.status, 200);
    });
});

describe('when it stays out of the way', () => {
    test('mode test (Vitest) and any mode not listed: nothing injected, nothing answered', async () => {
        const p = await project();
        try {
            for (const mode of ['test', 'staging']) {
                const s = await serve(p.root, { mode });
                try {
                    const r = await get(s.port, '/');
                    assert.doesNotMatch(r.body, /__devnotes/, mode);
                    const k = await get(s.port, '/__devnotes/keys.js');
                    assert.doesNotMatch(k.body, /__devnotes_config__/, mode);
                } finally { await s.close(); }
            }
            const s = await serve(p.root, { mode: 'staging', plugin: { modes: ['staging'] } });
            try { assert.match((await get(s.port, '/')).body, /__devnotes\/keys\.js/); } finally { await s.close(); }
        } finally { await p.cleanup(); }
    });
    test('a notes folder inside the public folder: off, and the reason logged', async () => {
        const p = await project();
        try {
            const s = await serve(p.root, { plugin: { dir: 'public/notes' } });
            try {
                assert.doesNotMatch((await get(s.port, '/')).body, /__devnotes/);
                assert.ok(s.logger.lines.error.some((l) => /could be served or shipped.*dev notes are off/.test(l)), s.logger.lines.error.join('\n'));
                // (A GET, not a POST: Vite 6 and 7 leave a file watcher behind for a POST to a path that does not exist.)
                assert.doesNotMatch((await get(s.port, '/__devnotes/keys.js')).body, /__devnotes_config__/);
            } finally { await s.close(); }
        } finally { await p.cleanup(); }
    });
    test('server.allowedHosts true: a warning, and the endpoint still takes only local names', async () => {
        const p = await project();
        try {
            const s = await serve(p.root, { config: { server: { allowedHosts: true } } });
            try {
                assert.ok(s.logger.lines.warn.some((l) => /allowedHosts is true/.test(l)));
                const r = await get(s.port, '/__devnotes/keys.js', { host: 'evil.test' });
                assert.notEqual(r.status, 200);
            } finally { await s.close(); }
        } finally { await p.cleanup(); }
    });
    test('server.allowedHosts as a list: those names are taken', async () => {
        const p = await project();
        try {
            const s = await serve(p.root, { config: { server: { allowedHosts: ['game.test'] } } });
            try {
                assert.equal((await get(s.port, '/__devnotes/keys.js', { host: `game.test:${s.port}` })).status, 200);
                assert.notEqual((await get(s.port, '/__devnotes/keys.js', { host: `other.test:${s.port}` })).status, 200);
            } finally { await s.close(); }
        } finally { await p.cleanup(); }
    });
    test('a config with its own fs.deny keeps it, plus the notes folder', async () => {
        const p = await project();
        try {
            const s = await serve(p.root, { config: { server: { fs: { deny: ['secret.txt'] } } } });
            try {
                const deny = s.server.config.server.fs.deny;
                assert.ok(deny.includes('secret.txt'));
                assert.ok(deny.includes(DENY_NOTES));
                assert.equal(deny.includes('.npmrc'), false);
            } finally { await s.close(); }
        } finally { await p.cleanup(); }
    });
});

describe('with a base path', () => {
    test('the tags, the endpoint in the config and the routes all carry the base; the folder is refused with it', async () => {
        const p = await project();
        try {
            const s = await serve(p.root, { config: { base: '/game/' } });
            try {
                const html = (await get(s.port, '/game/')).body;
                assert.match(html, /<script src="\/game\/__devnotes\/keys\.js"><\/script>/);
                assert.match(html, /<script type="module" src="\/game\/__devnotes\/widget\.js"><\/script>/);
                const k = await get(s.port, '/game/__devnotes/keys.js');
                assert.equal(k.status, 200);
                assert.match(k.body, /"endpoint":"\/game\/__devnotes\/note"/);
                const r = await postNote(s.port, '/game/__devnotes/note');
                assert.equal(r.status, 200, r.body);
                for (const path of [`/game/.devnotes/${r.json.name}.json`, `/game/.devnotes/${r.json.name}.json?raw`]) {
                    const g = await get(s.port, path);
                    assert.notEqual(g.status, 200, path);
                    assert.doesNotMatch(g.body, /The cube clips/);
                }
            } finally { await s.close(); }
        } finally { await p.cleanup(); }
    });
    test('a custom folder name is refused with the base taken off', async () => {
        const p = await project();
        try {
            const s = await serve(p.root, { config: { base: '/game/' }, plugin: { dir: 'notes-here' } });
            try {
                const r = await postNote(s.port, '/game/__devnotes/note');
                assert.equal(r.status, 200, r.body);
                for (const path of [`/game/notes-here/${r.json.name}.json`, `/game/NOTES-HERE/${r.json.name}.json?raw`, `/game/%6eotes-here/${r.json.name}.json`]) {
                    const g = await get(s.port, path);
                    assert.notEqual(g.status, 200, path);
                    assert.doesNotMatch(g.body, /The cube clips/);
                }
                assert.ok(s.server.config.server.fs.deny.some((d) => d.endsWith('notes-here/**')));
            } finally { await s.close(); }
        } finally { await p.cleanup(); }
    });
});

describe('vite build', () => {
    const files = async (dir) => {
        const out = [];
        const walk = async (d) => { for (const e of await readdir(d, { withFileTypes: true })) { const f = join(d, e.name); if (e.isDirectory()) await walk(f); else out.push(f); } };
        await walk(dir);
        return out;
    };
    for (const mode of ['production', 'development']) {
        test(`mode ${mode}: attach becomes a no-op, and nothing of the widget is in dist/ (with source maps)`, async () => {
            const p = await project();
            try {
                await vite.build({ root: p.root, mode, ...silenceBuild, plugins: [devNotes()], build: { sourcemap: true, minify: false } });
                const out = await files(join(p.root, 'dist'));
                assert.ok(out.some((f) => f.endsWith('.html')));
                assert.ok(out.some((f) => f.endsWith('.map')));
                for (const f of out) {
                    const text = await readFile(f, 'utf8');
                    assert.deepEqual(findMarkers(text), [], f);
                    assert.doesNotMatch(text, /modern-screenshot/, f);
                }
                const html = await readFile(join(p.root, 'dist', 'index.html'), 'utf8');
                assert.doesNotMatch(html, /__devnotes/);
            } finally { await p.cleanup(); }
        });
    }
    test('a build that carries a marker fails: in the code, in the HTML, or only in a source map', async () => {
        const cases = [
            { main: "console.log('/__devnotes/note');\n" },
            { html: '<!doctype html><html><head><title>__devNotesQueue</title></head><body><script type="module" src="/main.js"></script></body></html>\n' },
            { main: "// globalThis.__devnotes_widget__ lives only in this comment\nconsole.log(1);\n", sourcemap: true },
            // The shim by its file path (not the package name): the no-op swap does not apply, and the guard catches it.
            { main: `import { attach } from ${JSON.stringify(join(REPO, 'src/attach.js'))};\nattach({});\n` },
            // Inside a data: URL: Vite inlines a small `?url` import of a script as base64.
            { main: "import u from './w.js?url';\nconsole.log(u);\n", extra: { 'w.js': "console.log('/__devnotes/note');\n" } },
            // An inline worker (a string in the main chunk).
            { main: "import W from './w.js?worker&inline';\nnew W();\n", extra: { 'w.js': "console.log(globalThis.__devnotes_widget__);\n" } },
            // A worker that imports attach, built without the plugin in worker.plugins: the real shim, so it fails.
            { main: "new Worker(new URL('./w.js', import.meta.url), { type: 'module' });\n", extra: { 'w.js': "import { attach } from '@misterbeardy/dev-notes/attach';\nattach({});\n" } },
        ];
        for (const c of cases) {
            const p = await project({ main: c.main ?? "console.log('game');\n", html: c.html, extra: c.extra });
            try {
                await assert.rejects(
                    vite.build({ root: p.root, ...silenceBuild, plugins: [devNotes()], build: { sourcemap: !!c.sourcemap, minify: false } }),
                    /carries the dev-notes widget/,
                    JSON.stringify(c),
                );
            } finally { await p.cleanup(); }
        }
    });
    test('./widget imported without a guard fails the build, statically or dynamically, in every mode', async () => {
        const cases = [
            "import { mount } from '@misterbeardy/dev-notes/widget';\nmount({ endpoint: '/api/dev-notes' });\n",
            "import('@misterbeardy/dev-notes/widget').then((m) => m.mount());\n",
            // A guard the bundler cannot read at build time is no guard.
            "if (window.devNotesOn) import('@misterbeardy/dev-notes/widget').then((m) => m.mount());\n",
        ];
        for (const main of cases) {
            for (const mode of ['production', 'development']) {
                const p = await project({ main });
                try {
                    await assert.rejects(
                        vite.build({ root: p.root, mode, ...silenceBuild, plugins: [devNotes()], build: { minify: false } }),
                        (e) => /carries the dev-notes widget/.test(e.message) && /dev-notes\/widget' only with a dynamic import/.test(e.message),
                        `${mode}: ${main}`,
                    );
                } finally { await p.cleanup(); }
            }
        }
    });
    test('./widget behind `if (import.meta.env.DEV)` with a dynamic import: a production build is clean', async () => {
        const p = await project({ main: "if (import.meta.env.DEV) {\n  import('@misterbeardy/dev-notes/widget').then(({ mount }) => mount({ endpoint: '/api/dev-notes' }));\n}\nconsole.log('game');\n" });
        // A build in mode development earlier in this process leaves NODE_ENV=development behind, and then
        // import.meta.env.DEV is true in the next build too: start from a clean one.
        const was = process.env.NODE_ENV;
        delete process.env.NODE_ENV;
        try {
            await vite.build({ root: p.root, ...silenceBuild, plugins: [devNotes()], build: { sourcemap: true } });
            const out = await files(join(p.root, 'dist'));
            for (const f of out) {
                const text = await readFile(f, 'utf8');
                assert.deepEqual(findMarkers(text), [], f);
                // A source map keeps the game's own source, import line and all; the widget's code is in no file.
                if (!f.endsWith('.map')) assert.doesNotMatch(text, /modern-screenshot|dev-notes\/widget/, f);
                assert.doesNotMatch(text, /modern-screenshot/, f);
            }
        } finally {
            if (was === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = was;
            await p.cleanup();
        }
    });
    test('the same guarded import with minify: false: still clean (the dead branch is dropped by tree-shaking, not by the minifier)', async () => {
        const p = await project({ main: "if (import.meta.env.DEV) {\n  import('@misterbeardy/dev-notes/widget').then(({ mount }) => mount());\n}\n" });
        try {
            let failed = null;
            const was = process.env.NODE_ENV;
            delete process.env.NODE_ENV;
            try { await vite.build({ root: p.root, ...silenceBuild, plugins: [devNotes()], build: { minify: false } }); } catch (e) { failed = e; } finally {
                if (was === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = was;
            }
            assert.equal(failed, null, failed?.message);
            for (const f of await files(join(p.root, 'dist'))) assert.deepEqual(findMarkers(await readFile(f, 'utf8')), [], f);
        } finally { await p.cleanup(); }
    });
    test('a worker that imports attach builds clean with `worker: { plugins: () => [devNotes()] }`', async () => {
        const p = await project({
            main: "new Worker(new URL('./w.js', import.meta.url), { type: 'module' });\n",
            extra: { 'w.js': "import { attach } from '@misterbeardy/dev-notes/attach';\nattach({});\nconsole.log('worker');\n" },
        });
        try {
            await vite.build({ root: p.root, ...silenceBuild, plugins: [devNotes()], worker: { format: 'es', plugins: () => [devNotes()] }, build: { minify: false } });
            const out = await files(join(p.root, 'dist'));
            assert.ok(out.some((f) => /\/w-[^/]*\.js$/.test(f)), 'the worker is its own file');
            for (const f of out) assert.deepEqual(findMarkers(await readFile(f, 'utf8')), [], f);
        } finally { await p.cleanup(); }
    });
    test('vite preview answers no note endpoint', async () => {
        const p = await project();
        try {
            await vite.build({ root: p.root, ...silenceBuild, plugins: [devNotes()] });
            const pv = await vite.preview({ root: p.root, ...silenceBuild, plugins: [devNotes()], preview: { host: '127.0.0.1', port: 0 } });
            try {
                const port = pv.httpServer.address().port;
                const r = await postNote(port);
                assert.notEqual(r.status, 200);
                assert.equal(r.json?.ok, undefined);
                const k = await get(port, '/__devnotes/keys.js');
                assert.doesNotMatch(k.body, /__devnotes_config__/);
                assert.deepEqual(await readdir(p.root).then((n) => n.filter((x) => x === '.devnotes')), []);
            } finally { await pv.close(); }
        } finally { await p.cleanup(); }
    });
});

describe('the pieces', () => {
    test('the plugins: serve and build-guard; the guard runs first and only for builds', () => {
        const [serveP, guard] = devNotes();
        assert.equal(serveP.name, 'dev-notes:serve');
        assert.equal(guard.name, 'dev-notes:build-guard');
        assert.equal(guard.enforce, 'pre');
        assert.equal(guard.apply, 'build');
        assert.equal(serveP.apply({}, { command: 'serve', mode: 'development' }), true);
        assert.equal(serveP.apply({}, { command: 'serve', mode: 'development', isPreview: true }), false);
        assert.equal(serveP.apply({}, { command: 'build', mode: 'development' }), false);
        assert.equal(serveP.apply({}, { command: 'serve', mode: 'test' }), false);
    });
    test('the no-op attach has the shim\'s names and none of the markers', async () => {
        const noop = await import(`data:text/javascript,${encodeURIComponent(NOOP_ATTACH)}`);
        assert.deepEqual(Object.keys(noop).sort(), Object.keys(shim).sort());
        assert.equal(typeof noop.attach({ renderer: {} }), 'function');
        assert.deepEqual(findMarkers(NOOP_ATTACH), []);
        assert.ok(findMarkers(await readFile(join(REPO, 'src/attach.js'), 'utf8')).length > 0);
    });
    test('markers inside script data: URLs are found: base64, percent-encoded, nested', () => {
        const b64 = (t) => Buffer.from(t).toString('base64');
        assert.deepEqual(findMarkers(`const u = "data:text/javascript;base64,${b64("fetch('/__devnotes/note')")}";`), ['/__devnotes/']);
        assert.deepEqual(findMarkers(`x = 'data:application/javascript;charset=utf-8;base64,${b64('globalThis.__devnotes_widget__=1')}'`), ['__devnotes_widget__']);
        assert.deepEqual(findMarkers(`data:text/javascript,fetch(%22%2F__devnotes%2Fnote%22)`), ['/__devnotes/']);
        const inner = `data:text/javascript;base64,${b64('self.__devNotesQueue=[]')}`;
        assert.deepEqual(findMarkers(`data:text/html;base64,${b64(`<script src="${inner}"></script>`)}`), ['__devNotesQueue']);
        // Other data: URLs, and a script one without a marker, are not a hit; a broken one is skipped.
        assert.deepEqual(findMarkers(`data:image/png;base64,${b64('/__devnotes/')} data:text/javascript;base64,${b64('console.log(1)')} data:text/javascript,%E0%A4%A`), []);
    });
    test('fs.deny entries: the usual name, and the folder by its path with glob characters escaped', () => {
        assert.deepEqual(denyFor(null), [DENY_NOTES]);
        assert.deepEqual(denyFor('/a/b (1)/n'), [DENY_NOTES, '/a/b \\(1\\)/n', '/a/b \\(1\\)/n/**']);
    });
    test('.gitignore: added once, only for a folder in the project, never through a link', async () => {
        const root = await mkdtemp(join(tmpdir(), 'devnotes-gi-'));
        try {
            assert.equal(ensureGitignore(root, join(root, '.devnotes')).written, true);
            assert.equal(ensureGitignore(root, join(root, '.devnotes')).written, false);
            assert.equal((await readFile(join(root, '.gitignore'), 'utf8')).match(/\/\.devnotes\//g).length, 1);
            await writeFile(join(root, '.gitignore'), 'node_modules');
            assert.equal(ensureGitignore(root, join(root, 'notes')).written, true);
            assert.equal(await readFile(join(root, '.gitignore'), 'utf8'), 'node_modules\n# Dev notes (@misterbeardy/dev-notes): kept on this machine, never committed\n/notes/\n');
            assert.equal(ensureGitignore(root, '/elsewhere/notes').written, false);
            await rm(join(root, '.gitignore'));
            await writeFile(join(root, 'real-ignore'), '');
            await symlink(join(root, 'real-ignore'), join(root, '.gitignore'));
            assert.equal(ensureGitignore(root, join(root, '.devnotes')).written, false);
            assert.equal(await readFile(join(root, 'real-ignore'), 'utf8'), '');
        } finally { await rm(root, { recursive: true, force: true }); }
    });
});
