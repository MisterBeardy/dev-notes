// `@misterbeardy/dev-notes/vite`: the Vite plugin.
//
//   import devNotes from '@misterbeardy/dev-notes/vite';
//   export default defineConfig({ plugins: [devNotes()] });
//
// Two plugins in one:
//
// - dev-notes:serve, only for `vite` (the dev server) in the modes listed (`development` by default): never for
//   `vite build`, `vite preview`, or a test runner (Vitest runs in mode `test`). It puts the key listener and the
//   widget first in <head>, answers /__devnotes/* (the widget's files and POST /__devnotes/note) in front of Vite's
//   own middleware, refuses every request for the notes folder, adds the folder to Vite's server.fs.deny as a second
//   wall, and adds it to .gitignore once.
// - dev-notes:build-guard, for every build: `@misterbeardy/dev-notes/attach` becomes a module that does nothing, and
//   the build fails if any JavaScript, HTML, CSS, SVG or source map it writes holds a sign of the widget, counting the
//   script `data:` URLs inside them (core/markers.js). A worker is built with `worker.plugins`, not `plugins`: a game
//   whose worker imports attach adds `worker: { plugins: () => [devNotes()] }`, or the worker gets the real shim and
//   the guard fails the build.
//
// Options: `dir` (the notes folder, `.devnotes`; DEV_NOTES_DIR wins), `modes` (['development']), `button` (true: the
// small Note button in the corner), `gitignore` (true), `maxNotes` (500), `perHour` (60), `secretPaths`,
// `secretQueryPaths` and `ids` (what is taken out of an address, and the ids a page is about: core/rules.js),
// `username` (null), and the box's look as mount() takes it: `corner`, `toast`, `placeholder`, `accent`, `accentText`.
//
// Nothing here imports Vite: the plugin is plain objects, so it works with Vite 6, 7 and 8.

import { readFileSync, lstatSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { createDevNotesHandler, normalizeBase, NOTE_ROUTE } from '../node/handler.js';
import { resolveNotesDir } from '../node/store.js';
import { findMarkers, isScannedFile } from '../core/markers.js';

const PKG = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
export const ATTACH_ID = `${PKG.name}/attach`;
const VIRTUAL_ATTACH = '\0dev-notes:attach-noop';
/** What a build gets in place of the attach shim: the same names, doing nothing, and none of the markers. */
export const NOOP_ATTACH = 'export function attach() { return function detach() {}; }\nexport default attach;\n';

// Every default server.fs.deny entry of the Vite versions this supports, written as each writes it (Vite 6 and 7 say
// '*.{crt,pem}', Vite 8 a longer list). A config
// that sets no deny of its own gets all of them plus ours; one that sets its own keeps it, plus ours (Vite joins
// the arrays a plugin's config() returns to the user's).
export const VITE_DENY_DEFAULTS = Object.freeze(['.env', '.env.*', '*.{crt,pem}', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**']);
export const DENY_NOTES = '**/.devnotes/**';

/** A path as a picomatch pattern that matches only itself: every glob character escaped, slashes forward. */
const globEscape = (p) => p.split(sep).join('/').replace(/[\\*?[\]{}()!+@|^$]/g, '\\$&');

/** The fs.deny entries for a notes folder: the usual name anywhere, and the folder itself by its full path. */
export function denyFor(notesDir) {
    const out = [DENY_NOTES];
    if (notesDir) { const g = globEscape(notesDir); out.push(g, `${g}/**`); }
    return out;
}

/** Add the notes folder to .gitignore once. Only a folder inside the project, and never through a link. */
export function ensureGitignore(root, notesDir) {
    const rel = relative(root, notesDir);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return { written: false, why: 'outside the project' };
    const name = rel.split(sep).join('/');
    const file = join(root, '.gitignore');
    let text = '';
    try {
        const st = lstatSync(file);
        if (!st.isFile()) return { written: false, why: '.gitignore is not a plain file' };
        text = readFileSync(file, 'utf8');
    } catch (e) {
        if (e?.code !== 'ENOENT') return { written: false, why: e.message };
    }
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    if ([`/${name}/`, `/${name}`, `${name}/`, name, `${name}/**`, `/${name}/**`].some((l) => lines.includes(l))) return { written: false, why: 'already there' };
    const add = `${text && !text.endsWith('\n') ? '\n' : ''}# Dev notes (@misterbeardy/dev-notes): kept on this machine, never committed\n/${name}/\n`;
    if (text) appendFileSync(file, add); else writeFileSync(file, add, { flag: 'wx' });
    return { written: true };
}

function readDist(name) {
    return readFileSync(new URL(`../../dist/${name}`, import.meta.url), 'utf8');
}

/** The plugin that runs under `vite` (see the top of this file). */
export function servePlugin(options = {}) {
    const modes = Array.isArray(options.modes) && options.modes.length ? options.modes : ['development'];
    let handler = null;
    let base = '/';
    let logger = console;
    return {
        name: 'dev-notes:serve',
        apply(_config, env) {
            return env.command === 'serve' && !env.isPreview && modes.includes(env.mode);
        },
        config(user) {
            const root = resolve(user.root || process.cwd());
            let notesDir = null;
            try { notesDir = resolveNotesDir({ dir: options.dir, root, env: process.env }); } catch { /* configResolved says why */ }
            const userDeny = user.server?.fs?.deny;
            const deny = [...(Array.isArray(userDeny) ? [] : VITE_DENY_DEFAULTS), ...denyFor(notesDir)];
            return { server: { fs: { deny } } };
        },
        configResolved(config) {
            logger = config.logger || console;
            base = normalizeBase(config.base);
            const allowed = config.server?.allowedHosts;
            if (allowed === true) {
                logger.warn('[dev-notes] server.allowedHosts is true: Vite answers any Host, but dev notes are still taken only for localhost names.');
            }
            const forbidDirs = [config.publicDir || null, config.build?.outDir ? resolve(config.root, config.build.outDir) : null].filter(Boolean);
            let keys;
            let widget;
            try {
                keys = readDist('keys.js');
                widget = readDist('widget.js');
            } catch (e) {
                logger.error(`[dev-notes] the widget's files are missing from the package (${e.message}): dev notes are off.`);
                return;
            }
            const browserConfig = {
                endpoint: `${base}${NOTE_ROUTE.slice(1)}`,
                button: options.button !== false,
                // The box's look, as the widget's mount() takes it (strings only; the widget checks each).
                ...Object.fromEntries(['corner', 'toast', 'placeholder', 'accent', 'accentText']
                    .filter((k) => typeof options[k] === 'string').map((k) => [k, options[k]])),
                secretPaths: options.secretPaths || [],
                secretQueryPaths: options.secretQueryPaths || [],
                maxNotes: options.maxNotes,
                perHour: options.perHour,
                version: PKG.version,
            };
            try {
                handler = createDevNotesHandler({
                    root: config.root,
                    dir: options.dir,
                    env: process.env,
                    forbidDirs,
                    allowedHosts: Array.isArray(allowed) ? allowed : [],
                    base,
                    maxNotes: options.maxNotes,
                    perHour: options.perHour,
                    secretPaths: options.secretPaths,
                    secretQueryPaths: options.secretQueryPaths,
                    ids: options.ids,
                    username: options.username ?? null,
                    git: options.git ?? true,
                    logger: { error: (...a) => logger.error(a.map(String).join(' ')) },
                    assets: {
                        '/__devnotes/keys.js': { type: 'text/javascript; charset=utf-8', body: `globalThis.__devnotes_config__ = ${JSON.stringify(browserConfig)};\n${keys}` },
                        '/__devnotes/widget.js': { type: 'text/javascript; charset=utf-8', body: widget },
                    },
                });
            } catch (e) {
                handler = null;
                logger.error(`[dev-notes] ${e.message}: dev notes are off.`);
                return;
            }
            if (options.gitignore !== false) {
                try {
                    const r = ensureGitignore(config.root, handler.notesDir);
                    if (r.written) logger.info(`[dev-notes] added ${relative(config.root, handler.notesDir)}/ to .gitignore`);
                } catch (e) { logger.warn(`[dev-notes] could not add the notes folder to .gitignore: ${e.message}`); }
            }
        },
        configureServer(server) {
            // Added here, not in a returned function, so it runs before Vite's own middleware (and its base step).
            if (handler) server.middlewares.use(handler);
        },
        transformIndexHtml: {
            // After Vite's own HTML step, so Vite never tries to load the widget's files as part of the app.
            order: 'post',
            handler() {
                if (!handler) return undefined;
                return [
                    { tag: 'script', attrs: { src: `${base}__devnotes/keys.js` }, injectTo: 'head-prepend' },
                    { tag: 'script', attrs: { type: 'module', src: `${base}__devnotes/widget.js` }, injectTo: 'head-prepend' },
                ];
            },
        },
        // For the tests: the handler, once configResolved has made it.
        get handler() { return handler; },
    };
}

/** The plugin that runs for every build (see the top of this file). */
export function buildGuardPlugin() {
    return {
        name: 'dev-notes:build-guard',
        apply: 'build',
        enforce: 'pre',
        resolveId(id) {
            return id === ATTACH_ID ? VIRTUAL_ATTACH : null;
        },
        load(id) {
            return id === VIRTUAL_ATTACH ? NOOP_ATTACH : null;
        },
        generateBundle: {
            // Last, so the HTML and every chunk are already in the bundle.
            order: 'post',
            handler(_options, bundle) {
                const hits = [];
                for (const [file, out] of Object.entries(bundle)) {
                    const texts = [];
                    if (out.type === 'chunk') {
                        texts.push(out.code);
                        if (out.map) texts.push(typeof out.map === 'string' ? out.map : JSON.stringify(out.map));
                    } else if (isScannedFile(file)) {
                        texts.push(typeof out.source === 'string' ? out.source : Buffer.from(out.source).toString('utf8'));
                    }
                    const found = [...new Set(texts.flatMap(findMarkers))];
                    if (found.length) hits.push(`${file}: ${found.join(', ')}`);
                }
                if (hits.length) {
                    this.error(`[dev-notes] this build carries the dev-notes widget, which must never ship:\n  ${hits.join('\n  ')}\n`
                        + 'Import attach only from \'@misterbeardy/dev-notes/attach\' (the build swaps it for a no-op); '
                        + 'import \'@misterbeardy/dev-notes/widget\' only with a dynamic import behind `if (import.meta.env.DEV)`, '
                        + 'and nothing else from the package; '
                        + 'a worker that imports attach needs `worker: { plugins: () => [devNotes()] }` in vite.config.');
                }
            },
        },
    };
}

/** The plugin, as Vite takes it: `plugins: [devNotes()]`. */
export default function devNotes(options = {}) {
    return [servePlugin(options), buildGuardPlugin()];
}
export { devNotes };
