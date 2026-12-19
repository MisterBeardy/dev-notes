// The browser suite's helpers: the fixture game (test/fixture/game) copied into a temporary project with this
// package and three linked into its node_modules, Vite started through its API with DEV_NOTES_DIR in another
// temporary folder, and a few readers for the notes and their pictures.
import { mkdtemp, mkdir, cp, rm, symlink, realpath, readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer, build, preview } from 'vite';
import { PNG } from 'pngjs';
import devNotes from '../../src/vite/plugin.js';

export const REPO = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const FIXTURE = join(REPO, 'test', 'fixture', 'game');

/** A fresh copy of the fixture game, as a project that installed this package. */
export async function project() {
    // The real path: macOS reaches its temp folder through a link, which Vite's HTML step cannot build from.
    const root = await realpath(await mkdtemp(join(tmpdir(), 'devnotes-game-')));
    await cp(FIXTURE, root, { recursive: true });
    await mkdir(join(root, 'node_modules', '@misterbeardy'), { recursive: true });
    await mkdir(join(root, 'node_modules', '.bin'), { recursive: true });
    await symlink(REPO, join(root, 'node_modules', '@misterbeardy', 'dev-notes'), 'dir');
    await symlink(join(REPO, 'node_modules', 'three'), join(root, 'node_modules', 'three'), 'dir');
    await symlink(join(REPO, 'bin', 'dev-notes.mjs'), join(root, 'node_modules', '.bin', 'dev-notes'));
    return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

const base = (root) => ({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [devNotes()],
    // The package is linked from outside the project (as `npm link` would); let Vite serve its files.
    server: { fs: { allow: [root, REPO] } },
});

/** `vite` on 127.0.0.1, a free port, with its notes in their own temporary folder. */
export async function startGame() {
    const p = await project();
    const notesDir = await realpath(await mkdtemp(join(tmpdir(), 'devnotes-notes-')));
    const before = process.env.DEV_NOTES_DIR;
    process.env.DEV_NOTES_DIR = notesDir;
    let server;
    try {
        server = await createServer({ ...base(p.root), mode: 'development', server: { ...base(p.root).server, host: '127.0.0.1', port: 0 } });
        await server.listen();
    } finally {
        if (before === undefined) delete process.env.DEV_NOTES_DIR; else process.env.DEV_NOTES_DIR = before;
    }
    const { port } = server.httpServer.address();
    return {
        url: `http://127.0.0.1:${port}/`,
        root: p.root,
        notesDir,
        async close() {
            // Let Vite finish what it started in the background (see `serve` in test/unit/plugin.test.js).
            await server.waitForRequestsIdle?.();
            await server.close();
            await p.cleanup();
            await rm(notesDir, { recursive: true, force: true });
        },
    };
}

// Vite's build and preview set NODE_ENV and leave it set, and a `vite` started later in the same process with
// NODE_ENV=production has import.meta.env.DEV false (the fixture would never attach): put it back after each.
async function keepNodeEnv(fn) {
    const was = process.env.NODE_ENV;
    try { return await fn(); } finally {
        if (was === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = was;
    }
}

/** `vite build` of a fresh copy (in `mode`), then `vite preview` of it on demand. */
export async function buildGame({ mode = 'production' } = {}) {
    const p = await project();
    await keepNodeEnv(() => build({ ...base(p.root), mode, build: { outDir: 'dist', emptyOutDir: true } }));
    return {
        root: p.root,
        dist: join(p.root, 'dist'),
        async preview() {
            const server = await keepNodeEnv(() => preview({ ...base(p.root), mode, preview: { host: '127.0.0.1', port: 0 } }));
            const { port } = server.httpServer.address();
            return { url: `http://127.0.0.1:${port}/`, close: () => new Promise((ok) => server.httpServer.close(() => ok())) };
        },
        cleanup: p.cleanup,
    };
}

/** The notes in a folder: `[{ name, doc, png }]`, oldest first (png: the decoded picture, or null). */
export async function readNotes(dir) {
    const names = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.json')).sort();
    const out = [];
    for (const n of names) {
        const text = await readFile(join(dir, n), 'utf8');
        if (!text.trim()) continue;
        const doc = JSON.parse(text);
        const png = doc.screenshot ? PNG.sync.read(await readFile(join(dir, doc.screenshot))) : null;
        out.push({ name: n.slice(0, -5), doc, png });
    }
    return out;
}

/** The average colour of a 5x5 block around (x, y), given in CSS pixels of a `cssWidth`-wide window. */
export function sample(png, x, y, cssWidth = 800) {
    const s = png.width / cssWidth;
    const cx = Math.round(x * s);
    const cy = Math.round(y * s);
    const sum = [0, 0, 0, 0];
    let n = 0;
    for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
            const px = Math.min(png.width - 1, Math.max(0, cx + dx));
            const py = Math.min(png.height - 1, Math.max(0, cy + dy));
            const i = (py * png.width + px) * 4;
            for (let c = 0; c < 4; c++) sum[c] += png.data[i + c];
            n++;
        }
    }
    return sum.map((v) => Math.round(v / n));
}

/** Is `got` (RGBA) within `tol` of `want` (RGB, opaque) on every channel? */
export const near = (got, want, tol = 40) => got[3] >= 250 && want.every((v, i) => Math.abs(got[i] - v) <= tol);

export const COLOURS = Object.freeze({
    red: [255, 0, 0], blue: [0, 0, 255], green: [0, 255, 0], sand: [230, 220, 180], hud: [0, 200, 0], dark: [16, 16, 16], over: [200, 0, 200],
});

/**
 * Skip the test, saying why, when this browser has no WebGL here (Firefox on a CI runner with no GL driver, say).
 * Only the tests that draw the scene call this; none is made to pass without it. Checked on a real document (not
 * about:blank), and the browser's own reason (webglcontextcreationerror) is printed, so a CI log says what failed.
 *
 * Chromium never skips: it draws WebGL in software (SwiftShader, playwright.config.js) on every machine, so no
 * WebGL there means the suite is set up wrong, and the test FAILS rather than passing green with nothing checked.
 */
export async function needWebGL(test, page, browserName) {
    await page.setContent('<!doctype html><canvas width="4" height="4"></canvas>');
    const { gl, reason } = await page.evaluate(() => {
        const c = document.querySelector('canvas');
        let why = '';
        c.addEventListener('webglcontextcreationerror', (e) => { why = e.statusMessage || 'no reason given'; });
        let ctx = null;
        try { ctx = c.getContext('webgl') || c.getContext('experimental-webgl'); } catch (e) { why = String(e?.message || e); }
        return { gl: !!ctx, reason: why || (ctx ? '' : 'getContext returned null') };
    });
    if (!gl && browserName !== 'firefox') {
        throw new Error(`${browserName} has no WebGL (${reason}): it should always have it here (Chromium through SwiftShader), so the suite is set up wrong (check the launch args in playwright.config.js)`);
    }
    if (!gl) console.log(`[${browserName}] no WebGL here (${reason}): skipping "${test.info().title}"`);
    test.skip(!gl, `${browserName} has no WebGL headless on this machine (${reason}), so the 3D picture cannot be checked here`);
}
