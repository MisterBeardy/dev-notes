// check-build over a bundle made without Vite, with esbuild (the one bundler in devDependencies; other bundlers can
// differ, which is why check-build runs over what they write). The README's client component, read from README.md
// itself so the two cannot drift, builds clean for production; every other way tried here, including the same check
// turned round into an early return, and the same page built for development, carries the widget, and check-build
// says so with exit 1.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink, realpath, readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { main as cli } from '../../bin/dev-notes.mjs';

const REPO = resolve(fileURLToPath(new URL('../../', import.meta.url)));

let root;
before(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'devnotes-bundle-')));
    await mkdir(join(root, 'node_modules', '@misterbeardy'), { recursive: true });
    await symlink(REPO, join(root, 'node_modules', '@misterbeardy', 'dev-notes'), 'dir');
    // A stand-in for React, enough for the README's component to bundle.
    await mkdir(join(root, 'node_modules', 'react'), { recursive: true });
    await writeFile(join(root, 'node_modules', 'react', 'package.json'), '{"name":"react","version":"0.0.0","type":"module","main":"index.js"}');
    await writeFile(join(root, 'node_modules', 'react', 'index.js'), 'export function useEffect(f) { f(); }\n');
});

/** The README's client component (the block that starts `// app/dev-notes.js`), word for word. */
async function readmeComponent() {
    const readme = await readFile(join(REPO, 'README.md'), 'utf8');
    const m = readme.match(/```js\n(\/\/ app\/dev-notes\.js\n[\s\S]*?)```/);
    assert.ok(m, 'README.md has the app/dev-notes.js block');
    return m[1];
}
after(() => rm(root, { recursive: true, force: true }));

/** Bundle `source` as a client entry (ESM, split, minified, NODE_ENV defined) and run check-build over it. */
async function bundle(name, source, { nodeEnv = 'production', minify = true } = {}) {
    const dir = join(root, name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'page.js'), source);
    await build({
        absWorkingDir: root, entryPoints: [join(dir, 'page.js')], outdir: join(dir, 'out'), bundle: true, splitting: true,
        format: 'esm', platform: 'browser', minify, logLevel: 'silent', define: { 'process.env.NODE_ENV': JSON.stringify(nodeEnv) },
    });
    const lines = [];
    const code = await cli(['check-build', join(name, 'out')], { root, out: (l) => lines.push(l), err: (l) => lines.push(l) });
    const files = await readdir(join(dir, 'out'));
    return { code, text: lines.join('\n'), files };
}

const GUARDED = `
export function DevNotes() {
    if (process.env.NODE_ENV === 'development') {
        import('@misterbeardy/dev-notes/widget').then(({ mount }) => mount({ endpoint: '/api/dev-notes' }));
    }
}
DevNotes();
`;

describe('check-build over a non-Vite bundle', () => {
    test('the README\'s client component, built for production: clean, minified or not, and no widget chunk', async () => {
        const source = await readmeComponent();
        assert.match(source, /if \(process\.env\.NODE_ENV === 'development'\) \{\n\s+import\('@misterbeardy\/dev-notes\/widget'\)/);
        for (const minify of [true, false]) {
            const r = await bundle(`readme-${minify}`, source, { minify });
            assert.equal(r.code, 0, r.text);
            assert.deepEqual(r.files, ['page.js']);
        }
        const dev = await bundle('readme-dev', source, { nodeEnv: 'development' });
        assert.equal(dev.code, 1, dev.text);
    });
    test('the check turned round into an early return, built for production: esbuild keeps the import, exit 1', async () => {
        const source = `export function DevNotes() {
    if (process.env.NODE_ENV !== 'development') return undefined;
    import('@misterbeardy/dev-notes/widget').then(({ mount }) => mount({ endpoint: '/api/dev-notes' }));
    return undefined;
}
DevNotes();
`;
        for (const minify of [true, false]) {
            const r = await bundle(`early-return-${minify}`, source, { minify });
            assert.equal(r.code, 1, r.text);
        }
    });
    test('the documented pattern, built for production: clean, and no chunk for the widget at all', async () => {
        const r = await bundle('guarded-prod', GUARDED);
        assert.equal(r.code, 0, r.text);
        assert.deepEqual(r.files, ['page.js']);
    });
    test('the same, unminified: still clean (the branch is dropped as dead code)', async () => {
        const r = await bundle('guarded-prod-plain', GUARDED, { minify: false });
        assert.equal(r.code, 0, r.text);
    });
    test('attach() the same way (a dynamic import behind the check), built for production: clean', async () => {
        const r = await bundle('attach-guarded', "if (process.env.NODE_ENV === 'development') {\n  import('@misterbeardy/dev-notes/attach').then(({ attach }) => attach({ renderer: {} }));\n}\n");
        assert.equal(r.code, 0, r.text);
        assert.deepEqual(r.files, ['page.js']);
    });
    test('the same page built for development carries the widget: exit 1, naming the chunk', async () => {
        const r = await bundle('guarded-dev', GUARDED, { nodeEnv: 'development' });
        assert.equal(r.code, 1, r.text);
        assert.match(r.text, /carries the dev-notes widget/);
        assert.match(r.text, /__devnotes_widget__/);
    });
    test('the README\'s own route, bundled for the server (esbuild, node, production): check-build stays clean', async () => {
        const readme = await readFile(join(REPO, 'README.md'), 'utf8');
        const m = readme.match(/```js\n(\/\/ app\/api\/notes\/route\.js[^\n]*\n[\s\S]*?)```/);
        assert.ok(m, 'README.md has the app/api/notes/route.js block');
        const dir = join(root, 'own-route');
        await mkdir(join(dir, 'lib'), { recursive: true });
        await writeFile(join(dir, 'lib', 'session.js'), 'export async function currentUser() { return null; }\n');
        await writeFile(join(dir, 'route.js'), m[1].replace("'@/lib/session'", "'./lib/session.js'"));
        for (const minify of [true, false]) {
            const out = join(dir, `out-${minify}`);
            await build({
                absWorkingDir: root, entryPoints: [join(dir, 'route.js')], outdir: out, bundle: true, splitting: true,
                format: 'esm', platform: 'node', minify, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"production"' },
            });
            const lines = [];
            const code = await cli(['check-build', join('own-route', `out-${minify}`)], { root, out: (l) => lines.push(l), err: (l) => lines.push(l) });
            assert.equal(code, 0, lines.join('\n'));
        }
    });
    test('@misterbeardy/dev-notes/rules and ./store carry no build marker, as files or bundled for production', async () => {
        const { findMarkers } = await import('../../src/core/markers.js');
        const pkg = JSON.parse(await readFile(join(REPO, 'package.json'), 'utf8'));
        assert.equal(pkg.exports['./rules'], './src/core/rules.js');
        assert.equal(pkg.exports['./store'], './src/node/store.js');
        assert.deepEqual(findMarkers(await readFile(join(REPO, 'src', 'core', 'rules.js'), 'utf8')), []);
        assert.deepEqual(findMarkers(await readFile(join(REPO, 'src', 'node', 'store.js'), 'utf8')), []);
        const source = "import { stripAddress, noteErrors, MAX_NOTE_CHARS } from '@misterbeardy/dev-notes/rules';\n"
            + "console.log(stripAddress({ pathname: location.pathname }).url, noteErrors().empty, MAX_NOTE_CHARS);\n";
        for (const minify of [true, false]) {
            const r = await bundle(`rules-${minify}`, source, { minify });
            assert.equal(r.code, 0, r.text);
        }
    });
    for (const [what, source] of [
        ['a static import', "import { mount } from '@misterbeardy/dev-notes/widget';\nmount();\n"],
        ['a dynamic import with no guard', "import('@misterbeardy/dev-notes/widget').then((m) => m.mount());\n"],
        ['a guard the bundler cannot read', "if (window.devNotes) import('@misterbeardy/dev-notes/widget').then((m) => m.mount());\n"],
        ['a guard on a variable the bundler does not define', "if (process.env.NEXT_PUBLIC_NOTES === '1') import('@misterbeardy/dev-notes/widget').then((m) => m.mount());\n"],
        ['the key listener imported for its side effect', "import '@misterbeardy/dev-notes/keys';\n"],
        ['the attach shim called with no guard', "import { attach } from '@misterbeardy/dev-notes/attach';\nattach({});\n"],
    ]) {
        test(`${what}, built for production: exit 1`, async () => {
            const r = await bundle(what.replace(/\W+/g, '-'), source);
            assert.equal(r.code, 1, r.text);
        });
    }
});
