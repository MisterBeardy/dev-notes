// Keeping a dev note on disk. The rules about what a note may hold are in ../core/rules.js; this is only where. Also
// `@misterbeardy/dev-notes/store`, for an app's own route (README, "Your own route, built on parts"): it imports
// nothing but rules.js and node: modules, so it carries none of the build markers the handlers do.
//
// One note is two files with the same base name in the notes folder (`.devnotes/` by default, git-ignored):
// `<base>.png` (when a picture was taken) and `<base>.json`. The format is the one the original app writes,
// with keys only ever added (see saveNote), so the same /notes routine reads notes from either.
//
// The names come from here (the time and a slug of the note's words), never from the request. Each file is written
// to a temporary name and renamed into place, the PNG first and the JSON last. The JSON name is first RESERVED with an
// empty file created exclusively (`wx`), so two notes can never be given the same name; an empty or unreadable JSON
// file is a note still being written, and every reader skips it.
//
// Ported from the original app. Where the app refused its uploads root and
// `public/`, the caller names the folders to refuse (`forbidDirs`: the Vite plugin passes publicDir and outDir).

import { mkdir, writeFile, rename, unlink, readdir, readFile, access, lstat } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import { join, resolve, sep, parse } from 'node:path';
import { randomBytes } from 'node:crypto';
import { noteBaseName, isNoteName, MAX_NOTES_KEPT, NOTE_SCHEMA } from '../core/rules.js';

/** The folder notes go in when nothing says otherwise, relative to the project. */
export const DEFAULT_NOTES_DIR = '.devnotes';

const inside = (dir, root) => dir === root || dir.startsWith(root.endsWith(sep) ? root : root + sep);

export class NotesDirRefused extends Error {
    constructor(message) { super(message); this.notesDirRefused = true; }
}

/**
 * The folder notes go in, as an absolute path: DEV_NOTES_DIR when set (a machine knob, and it wins), else `dir`, else
 * `.devnotes`, each relative to `root`. Throws NotesDirRefused, with the reason, when the folder:
 * - is the project itself or a folder above it (notes would land among the project's own files);
 * - is, or is inside, any of `forbidDirs` (a folder that is served or shipped, where a note could be read);
 * - exists and is a symbolic link, or is not a folder (a link could send notes anywhere).
 * Read once, when a handler is made; saveNote checks the link again before each write.
 */
export function resolveNotesDir({ dir = null, root = process.cwd(), env = process.env, forbidDirs = [] } = {}) {
    const base = resolve(root);
    const set = String(env?.DEV_NOTES_DIR || '').trim();
    const chosen = set || (typeof dir === 'string' && dir.trim() ? dir.trim() : DEFAULT_NOTES_DIR);
    const out = resolve(base, chosen);
    if (out === parse(out).root) throw new NotesDirRefused(`the notes folder cannot be the top of the disk (${out})`);
    if (inside(base, out)) throw new NotesDirRefused(`the notes folder ${out} is the project or a folder above it`);
    for (const f of forbidDirs) {
        if (typeof f !== 'string' || !f) continue;
        const bad = resolve(base, f);
        if (inside(out, bad)) throw new NotesDirRefused(`the notes folder ${out} is inside ${bad}, where a note could be served or shipped`);
    }
    let st = null;
    try { st = lstatSync(out); } catch (e) { if (e?.code !== 'ENOENT') throw e; }
    if (st?.isSymbolicLink()) throw new NotesDirRefused(`the notes folder ${out} is a symbolic link`);
    if (st && !st.isDirectory()) throw new NotesDirRefused(`the notes folder ${out} is not a folder`);
    return out;
}

const exists = (p) => access(p).then(() => true, () => false);
const tmpName = (dir, final) => join(dir, `.${final}.${randomBytes(6).toString('hex')}.tmp`);

/** Write bytes under a temporary name, then rename into place. */
async function writeAtomic(dir, name, bytes) {
    const tmp = tmpName(dir, name);
    await writeFile(tmp, bytes, { flag: 'wx' });
    try {
        await rename(tmp, join(dir, name));
    } catch (e) {
        await unlink(tmp).catch(() => {});
        throw e;
    }
}

/** How many whole notes (JSON files with a name this package makes) the folder holds: its top level only, so the
 *  notes in `pulled/` do not count against the cap. */
export async function countNotes(dir) {
    const names = await readdir(dir).catch(() => []);
    return names.filter((n) => n.endsWith('.json') && isNoteName(n.slice(0, -5))).length;
}

export class FolderFull extends Error {
    constructor() { super('the dev-notes folder is full'); this.folderFull = true; }
}

/**
 * Keep one note. Returns `{ name, doc }`: the base name and what the JSON file holds. Throws FolderFull when the folder
 * already holds `maxNotes` notes (nothing is deleted to make room), and NotesDirRefused when the folder has become a
 * symbolic link since it was resolved.
 *
 * The JSON has every key the original app writes, in its order, with the same meaning (`username` is null unless the caller
 * names someone, `ids` is `{}` with no ids hook, `panel` and `theme` are usually null in a game), then the keys this
 * package adds: `schema` (1), `source` (which package and version kept it), `capture` (what the picture was made
 * from), `extra` (what the game said about itself) and `commitDirty` (the working tree had changes at `commit`).
 */
export async function saveNote({
    dir, note, context = {}, png = null, username = null, commit = null, commitDirty = null, extra = null, source = null,
    now = new Date(), maxNotes = MAX_NOTES_KEPT,
}) {
    if (!dir) throw new Error('no folder for dev notes');
    await mkdir(dir, { recursive: true });
    if ((await lstat(dir)).isSymbolicLink()) throw new NotesDirRefused(`the notes folder ${dir} is a symbolic link`);
    if ((await countNotes(dir)) >= maxNotes) throw new FolderFull();

    // A name nobody holds, reserved by creating its JSON file exclusively: of two notes in the same millisecond with
    // the same words, exactly one gets each name (-2, -3… for the others). A leftover PNG of that name also skips it.
    let base = null;
    for (let n = 1; n <= 50 && !base; n++) {
        const b = noteBaseName(now, note, n);
        if (!isNoteName(b)) throw new Error('bad note name');
        if (await exists(join(dir, `${b}.png`))) continue;
        try {
            await writeFile(join(dir, `${b}.json`), '', { flag: 'wx' });
            base = b;
        } catch (e) {
            if (e?.code !== 'EEXIST') throw e;
        }
    }
    if (!base) throw new Error('too many notes with this name at once');

    const shot = png && png.length ? `${base}.png` : null;
    const doc = {
        note,
        createdAt: new Date(now).toISOString(),
        processed: false,
        summary: null,
        path: context?.url || '/',
        ids: context?.ids || {},
        panel: context?.panel ?? null,
        title: context?.title ?? null,
        window: context?.window || null,
        theme: context?.theme ?? null,
        commit,
        pageCommit: context?.pageCommit ?? null,
        username,
        errors: context?.errors || [],
        screenshot: shot,
        screenshotBytes: shot ? png.length : null,
        screenshotError: context?.screenshotError ?? null,
        // Added by this package; the original app's readers ignore keys they do not know.
        schema: NOTE_SCHEMA,
        source,
        capture: context?.capture ?? null,
        extra,
        commitDirty,
    };

    try {
        if (shot) await writeAtomic(dir, shot, png);
        // Renamed over the reservation: the JSON goes from empty to whole in one step.
        await writeAtomic(dir, `${base}.json`, `${JSON.stringify(doc, null, 2)}\n`);
    } catch (e) {
        // Only the files this call made: the reserved JSON name (which nobody else could have taken, `wx`) and the PNG
        // this call put under it (a leftover PNG of that name made the loop above skip the name). Nothing else.
        if (shot) await unlink(join(dir, shot)).catch(() => {});
        await unlink(join(dir, `${base}.json`)).catch(() => {});
        throw e;
    }
    return { name: base, doc };
}

/** The newest notes first (names sort by time), at most `take`. A JSON file that cannot be read is skipped. The top
 *  level only: notes in `pulled/` are not listed. */
export async function listNotes(dir, { take = 50 } = {}) {
    if (!dir) return [];
    const limit = Math.max(1, Math.min(200, Math.trunc(Number(take)) || 50));
    const names = (await readdir(dir).catch(() => []))
        .filter((n) => n.endsWith('.json') && isNoteName(n.slice(0, -5)))
        .sort()
        .reverse()
        .slice(0, limit);
    const out = [];
    for (const n of names) {
        try {
            const doc = JSON.parse(await readFile(join(dir, n), 'utf8'));
            if (doc && typeof doc === 'object' && !Array.isArray(doc)) out.push({ ...doc, name: n.slice(0, -5) });
        } catch { /* half-read or hand-edited: skipped, never fatal */ }
    }
    return out;
}
