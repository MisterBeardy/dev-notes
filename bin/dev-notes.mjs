#!/usr/bin/env node
// The dev-notes command. Run it as `npx --no -- dev-notes <command>` (or `dev-notes <command>` inside an npm script),
// so npx never fetches a package of the same name from the registry.
//
//   list [--json]                       the notes not yet handled, oldest first (what /notes reads, with --json)
//   done <name> "<summary>" [--again]   mark one handled, with a one-line summary
//   init [--force]                      set a project up: the /notes command for Claude Code, .gitignore, the config
//   check-build <dir>                   fail (exit 1) if a production build carries any sign of the widget
//
// Every command works in the folder it is run from (the project). The notes folder is DEV_NOTES_DIR when set, else
// the `dir` in dev-notes.config.json, else `.devnotes`: the same rule the Vite plugin uses, so a project that gives
// the plugin a `dir` gives the config file the same one (or uses DEV_NOTES_DIR for both). Exit codes: 0 done, 1 the
// command failed (a build that carries the widget, a note that cannot be marked), 2 a usage mistake.

import { readFile, writeFile, mkdir, lstat, readdir, copyFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { realpathSync } from 'node:fs';
import { join, relative, resolve, dirname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unprocessedNotes, markNoteProcessed } from '../src/node/inbox.js';
import { resolveNotesDir } from '../src/node/store.js';
import { findMarkers, isScannedFile, BUILD_MARKERS } from '../src/core/markers.js';
import { ensureGitignore } from '../src/vite/plugin.js';

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_FILE = 'dev-notes.config.json';
const TEMPLATE = join(PKG_ROOT, 'templates', 'notes.md');
const COMMAND_FILE = join('.claude', 'commands', 'notes.md');

export const USAGE = `Usage: npx --no -- dev-notes <command>

  list [--json]                       the notes not yet handled, oldest first
  done <name> "<summary>" [--again]   mark one handled (--again replaces an earlier summary)
  init [--force]                      set this project up for /notes (--force replaces notes.md)
  check-build <dir>                   fail if a production build carries the widget
`;

class UsageError extends Error {}

/** dev-notes.config.json in the project, or {} when there is none. A file that is not a JSON object is an error. */
async function readConfig(root) {
    let text;
    try { text = await readFile(join(root, CONFIG_FILE), 'utf8'); } catch (e) {
        if (e?.code === 'ENOENT') return {};
        throw e;
    }
    let doc;
    try { doc = JSON.parse(text); } catch { throw new Error(`${CONFIG_FILE} is not valid JSON`); }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`${CONFIG_FILE} is not a JSON object`);
    return doc;
}

const configDir = (config) => (typeof config?.dir === 'string' ? config.dir : null);
const notesDir = async (root, env) => resolveNotesDir({ dir: configDir(await readConfig(root)), root, env });

async function list({ root, env, out, json }) {
    const dir = await notesDir(root, env);
    const notes = await unprocessedNotes(dir);
    if (json) {
        out(JSON.stringify(notes.map((n) => ({ ...n.doc, name: n.name, where: n.where, inBoth: !!n.inBoth, json: n.json, picture: n.picture })), null, 2));
        return 0;
    }
    if (!notes.length) { out(`No notes waiting in ${dir}.`); return 0; }
    for (const { name, where, inBoth, doc, picture } of notes) {
        const by = doc.username ? `${doc.username}, ` : '';
        out(`${name}  [${where === 'pulled' ? 'pulled' : 'here'}${inBoth ? ', ALSO IN THE OTHER PLACE' : ''}]\n`
            + `  ${doc.createdAt || '?'}  ${doc.path || '/'}  (${by}build ${doc.commit || '?'}${doc.commitDirty ? ' with changes' : ''})\n`
            + `  ${String(doc.note ?? '').split('\n')[0].slice(0, 160)}${picture ? `\n  picture: ${picture}` : ''}`);
    }
    out(`${notes.length} note(s) waiting.`);
    return 0;
}

async function done({ root, env, out, words, again }) {
    if (words.length < 2) throw new UsageError('done needs a note\'s name and a one-line summary: done <name> "<summary>"');
    const [name, ...summary] = words;
    const doc = await markNoteProcessed(await notesDir(root, env), name, summary.join(' '), { again });
    out(`${name}: processed. ${doc.summary}`);
    return 0;
}

/** The npm scripts init suggests (and never writes): inside a script the bin is on PATH, so no npx. */
export const SCRIPTS = Object.freeze({ notes: 'dev-notes list', 'notes:done': 'dev-notes done', 'check-build': 'dev-notes check-build dist' });

async function init({ root, env, out, force }) {
    // 1. The /notes command for Claude Code.
    const target = join(root, COMMAND_FILE);
    const there = await lstat(target).catch(() => null);
    if (there && !there.isFile()) throw new Error(`${COMMAND_FILE} is not a plain file: left alone`);
    if (there && !force) out(`  ${COMMAND_FILE}: already there, left as it is (--force replaces it)`);
    else {
        await mkdir(dirname(target), { recursive: true });
        // Without --force, never over a file: one made between the look above and here is left alone too.
        try {
            await copyFile(TEMPLATE, target, there ? 0 : fsConstants.COPYFILE_EXCL);
            out(`  ${COMMAND_FILE}: ${there ? 'replaced' : 'written'}`);
        } catch (e) {
            if (e?.code !== 'EEXIST') throw e;
            out(`  ${COMMAND_FILE}: already there, left as it is (--force replaces it)`);
        }
    }

    // 2. The config file, only when there is none.
    let config = {};
    try {
        await writeFile(join(root, CONFIG_FILE), `${JSON.stringify({ pull: null }, null, 2)}\n`, { flag: 'wx' });
        out(`  ${CONFIG_FILE}: written`);
    } catch (e) {
        if (e?.code !== 'EEXIST') throw e;
        config = await readConfig(root);
        out(`  ${CONFIG_FILE}: already there, left as it is`);
    }

    // 3. The notes folder in .gitignore (once; the Vite plugin does the same when it starts).
    const dir = resolveNotesDir({ dir: configDir(config), root, env });
    const g = ensureGitignore(root, dir);
    out(`  .gitignore: ${g.written ? `added /${relative(root, dir).split(sep).join('/')}/` : `not changed (${g.why})`}`);

    // 4. What init does not do itself: the Vite config and the npm scripts are the project's, so it only shows them.
    let pkg = null;
    try { pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')); } catch { /* no package.json: show them all */ }
    const missing = Object.entries(SCRIPTS).filter(([k]) => !pkg?.scripts?.[k]);
    out(`
Add the plugin to vite.config.js (init does not edit it):

  import devNotes from '@misterbeardy/dev-notes/vite';
  export default defineConfig({ plugins: [devNotes()] });
`);
    if (missing.length) {
        out(`Scripts you may want under "scripts" in package.json (not added for you):

${missing.map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}
`);
    }
    out('Then run `vite`, press Alt+N in the game, and run /notes in Claude Code.');
    return 0;
}

/** Every regular file under `dir`, as paths relative to it, sorted. Links are not followed. */
async function walk(dir, rel = '') {
    const out = [];
    for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
        const p = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) out.push(...await walk(dir, p));
        else if (e.isFile()) out.push(p);
    }
    return out.sort();
}

/** The build guard's scan, over a folder already written: `{ scanned, hits: [{ file, markers }] }`. */
export async function scanBuild(dir) {
    const hits = [];
    let scanned = 0;
    for (const file of (await walk(dir)).filter(isScannedFile)) {
        scanned++;
        const markers = findMarkers(await readFile(join(dir, file), 'utf8'));
        if (markers.length) hits.push({ file, markers });
    }
    return { scanned, hits };
}

async function checkBuild({ root, out, err, words }) {
    if (words.length !== 1) throw new UsageError('check-build needs the build folder: check-build <dir>');
    const dir = resolve(root, words[0]);
    const st = await lstat(dir).catch(() => null);
    if (!st?.isDirectory()) throw new UsageError(`${words[0]} is not a folder (build the project first)`);
    const { scanned, hits } = await scanBuild(dir);
    if (!scanned) {
        // A wrong path must not read as a clean build.
        err(`check-build: ${words[0]} holds no JavaScript, HTML, CSS, SVG or source map: is it the build folder?`);
        return 2;
    }
    if (hits.length) {
        err(`check-build: ${words[0]} carries the dev-notes widget, which must never ship:\n${hits.map((h) => `  ${h.file}: ${h.markers.join(', ')}`).join('\n')}`);
        return 1;
    }
    out(`check-build: ${scanned} file(s) in ${words[0]}, no sign of the dev-notes widget (${BUILD_MARKERS.join(', ')}).`);
    return 0;
}

/** Run one command. Resolves with the exit code; `out` and `err` take lines (the tests pass their own). */
export async function main(argv = process.argv.slice(2), { root = process.cwd(), env = process.env, out = console.log, err = console.error } = {}) {
    const [verb, ...rest] = argv;
    const flags = new Set(rest.filter((a) => a.startsWith('--')));
    const words = rest.filter((a) => !a.startsWith('--'));
    const known = { list: ['--json'], done: ['--again'], init: ['--force'], 'check-build': [] }[verb];
    try {
        if (!verb) { err(USAGE); return 2; }
        if (verb === 'help' || verb === '--help' || verb === '-h') { out(USAGE); return 0; }
        if (verb === 'pull') {
            err('dev-notes: `pull` is not in this version (0.1.0). To read notes kept on another machine, copy their '
                + '.png and .json files into the pulled/ folder inside the notes folder here; list and done read them there.');
            return 2;
        }
        if (!known) throw new UsageError(`unknown command: ${verb}`);
        const unknown = [...flags].filter((f) => !known.includes(f));
        if (unknown.length) throw new UsageError(`${verb} does not take ${unknown.join(', ')}`);
        if (verb === 'list') {
            if (words.length) throw new UsageError('list takes no names');
            return await list({ root, env, out, json: flags.has('--json') });
        }
        if (verb === 'done') return await done({ root, env, out, words, again: flags.has('--again') });
        if (verb === 'init') {
            if (words.length) throw new UsageError('init takes no names');
            return await init({ root, env, out, force: flags.has('--force') });
        }
        return await checkBuild({ root, out, err, words });
    } catch (e) {
        if (e instanceof UsageError) { err(`dev-notes: ${e.message}\n\n${USAGE}`); return 2; }
        err(`dev-notes: ${e?.message || e}`);
        return 1;
    }
}

// Run as a command (directly, or through node_modules/.bin's link), not when a test imports it.
const isMain = (() => {
    try { return !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
})();
if (isMain) main().then((code) => { process.exitCode = code; });
