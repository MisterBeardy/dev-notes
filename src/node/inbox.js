// The notes on this machine that are waiting to be handled, and marking one handled with its one-line summary. The
// `list` and `done` commands (and the /notes routine through them) read and write through here.
//
// Two places: the folder's top level holds the notes made here (Alt+N under `vite`), and `pulled/` inside it holds
// notes brought in from another host (the original app keeps its staging host's notes there), which the cap on new
// notes never counts. Listing and marking read both; a name found in both is refused.
//
// Every name is checked (isNoteName) before a path is made from it, and only regular files are read: a symbolic link
// in the folder is not a note, and a folder (the notes folder or `pulled/`) that is a link is refused. Nothing is
// ever deleted.
//
// Ported from the original app, without the parts that only a pull uses.

import { readdir, readFile, writeFile, rename, unlink, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { isNoteName, markedDoc, PULLED_DIR } from '../core/rules.js';

/** Where notes brought in from another host are kept: `pulled/` in the notes folder. */
export const pulledDir = (dir) => join(dir, PULLED_DIR);

const tmpPath = (dir, name) => join(dir, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
const isFile = (p) => lstat(p).then((s) => s.isFile(), () => false);

/** The file names in the folder (none when it does not exist yet). */
export const localFiles = async (dir) => readdir(dir).catch(() => []);

/** Refuse a folder that is a symbolic link: it could point anywhere, and marking writes into it. Missing is fine. */
async function refuseLinkedFolder(dir) {
    const st = await lstat(dir).catch(() => null);
    if (st?.isSymbolicLink()) throw new Error(`${dir} is a symbolic link: not reading notes through it`);
    if (st && !st.isDirectory()) throw new Error(`${dir} is not a folder`);
}

/** The whole notes in one folder: `{ name, where, doc, json, picture }`. An empty or unreadable JSON is skipped. */
async function notesIn(dir, where) {
    await refuseLinkedFolder(dir);
    const out = [];
    for (const n of (await localFiles(dir)).filter((f) => f.endsWith('.json') && isNoteName(f.slice(0, -5)))) {
        const name = n.slice(0, -5);
        const json = join(dir, n);
        if (!(await isFile(json))) continue;
        let doc;
        try { doc = JSON.parse(await readFile(json, 'utf8')); } catch { continue; }
        if (!doc || typeof doc !== 'object' || Array.isArray(doc)) continue;
        const png = join(dir, `${name}.png`);
        out.push({ name, where, doc, json, picture: (await isFile(png)) ? png : null });
    }
    return out;
}

/**
 * Every whole note here, oldest first: the ones made here (top level, `where: 'laptop'`) and the pulled ones
 * (`where: 'pulled'`). Each is `{ name, where, doc, json, picture }` (picture: the PNG's path, or null). A name found
 * in both places is listed from both, each with `inBoth: true`. (`laptop` is the original app's word, kept so one /notes
 * routine reads both.)
 */
export async function readNotes(dir) {
    const all = [...await notesIn(dir, 'laptop'), ...await notesIn(pulledDir(dir), 'pulled')];
    const seen = new Map();
    for (const n of all) seen.set(n.name, (seen.get(n.name) || 0) + 1);
    return all
        .map((n) => (seen.get(n.name) > 1 ? { ...n, inBoth: true } : n))
        .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : x.where < y.where ? -1 : 1));
}

/** The notes not yet handled, oldest first. */
export const unprocessedNotes = async (dir) => (await readNotes(dir)).filter((n) => n.doc.processed !== true);

/**
 * Mark one note handled, by name, wherever it is (the top level or `pulled/`): `processed: true`, the one-line
 * `summary` and `processedAt`, written to a temporary file and renamed over the JSON. Refuses a name that is not a
 * note's, a name found in both places, a note that is missing, not a regular file, or still being written, and one
 * already marked (unless `again`). Returns the new JSON.
 */
export async function markNoteProcessed(notesDir, name, summary, { now = new Date(), again = false } = {}) {
    if (!isNoteName(name)) throw new Error(`not a note name: ${name}`);
    await refuseLinkedFolder(notesDir);
    await refuseLinkedFolder(pulledDir(notesDir));
    const places = [];
    for (const d of [notesDir, pulledDir(notesDir)]) {
        const st = await lstat(join(d, `${name}.json`)).catch(() => null);
        if (st) places.push({ d, st });
    }
    if (places.length > 1) throw new Error(`${name} is in both the notes folder and pulled/: move one away by hand first`);
    if (places[0] && !places[0].st.isFile()) throw new Error(`${name}.json is not a regular file`);
    const dir = places[0]?.d || notesDir;
    const path = join(dir, `${name}.json`);
    let text;
    try { text = await readFile(path, 'utf8'); } catch { throw new Error(`no note called ${name}`); }
    if (!text.trim()) throw new Error(`${name} is still being written`);
    let doc;
    try { doc = JSON.parse(text); } catch { throw new Error(`${name}.json could not be read`); }
    const next = markedDoc(doc, summary, { now, again });
    const tmp = tmpPath(dir, `${name}.json`);
    await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, { flag: 'wx' });
    try {
        await rename(tmp, path);
    } catch (e) {
        await unlink(tmp).catch(() => {});
        throw e;
    }
    return next;
}
