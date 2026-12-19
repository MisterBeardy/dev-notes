// The note endpoint, as a Connect-style handler `(req, res, next)`: what the Vite plugin mounts in front of Vite's
// own middleware, and what a plain Node server can mount too. The checks on a note itself live in makeNoteKeeper,
// which the fetch-style handler (fetch.js, for a route handler that takes a Request) shares, so the two can never
// take different notes.
//
// It answers three kinds of request and passes everything else on with next():
// - any request whose path reaches the notes folder (decoded, case-insensitive, through /@fs/ too): 404, so a note
//   can never be served as a file;
// - `POST /__devnotes/note`: keep one note;
// - `GET /__devnotes/<name>` for the names in `assets`, a fixed map the caller builds at startup (the widget's
//   files): never a path joined from the request.
//
// Every /__devnotes/ request must come from this machine (a loopback address, IPv4, IPv6 or IPv4-mapped) and name a
// local host in its Host header (localhost, *.localhost, 127.0.0.1, [::1], or one of `allowedHosts`, which the Vite
// plugin fills from Vite's own server.allowedHosts). The Host check is what stops DNS rebinding: a page on another
// site that gets its name pointed at 127.0.0.1 still sends its own name as the Host. Anything else gets 404.
//
// A note must also come from a page of this same origin (Origin is exactly this server's scheme://Host, never
// "null"; Sec-Fetch-Site, when sent, says same-origin), carry `X-Dev-Notes: 1` (a header a form cannot set, so a
// cross-site page needs a preflight, which nothing here answers), be multipart, and stay under the size cap, counted
// as it arrives. The fields follow the original app's route: a note of 1 to 2000 characters, a context of at
// most 32 KB, an extra of at most 8 KB, a PNG (signature and IHDR) of at most 5 MB. The hourly limit is taken only
// for a note that passed every check. File names come from the store, never the request. Every answer is no-store
// and nosniff.

import { readFileSync, realpathSync } from 'node:fs';
import { resolve, sep, dirname, basename, join } from 'node:path';
import {
    MAX_BODY_BYTES, MAX_SHOT_BYTES, MAX_NOTE_CHARS, MAX_CONTEXT_CHARS, MAX_EXTRA_CHARS, MAX_NOTES_KEPT, NOTES_PER_HOUR,
    noteErrors, isPng, cleanContext, cleanExtra, makeRateLimit,
} from '../core/rules.js';
import { resolveNotesDir, saveNote } from './store.js';
import { gitState } from './git.js';

const PKG = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
/** What a note says kept it. */
export const SOURCE = `${PKG.name}@${PKG.version}`;
/** Every route of the widget's own starts with this. */
export const ROUTE_PREFIX = '/__devnotes/';
export const NOTE_ROUTE = `${ROUTE_PREFIX}note`;

/** A base path as '/', or '/game/': a leading and a trailing slash. Anything that is not a path (a full URL, './')
 *  is '/', which is what Vite's dev server uses for those. */
export function normalizeBase(base) {
    if (typeof base !== 'string' || !base.startsWith('/') || base.startsWith('//')) return '/';
    return base.endsWith('/') ? base : `${base}/`;
}

/* ---- who may ask ---------------------------------------------------------------------------------------------- */

/** Is this socket address this machine? 127.0.0.0/8, ::1, and either written IPv4-mapped (::ffff:127.0.0.1). */
export function isLoopback(address) {
    let a = String(address ?? '').trim().toLowerCase();
    if (a.startsWith('::ffff:')) a = a.slice(7);
    if (a === '::1' || a === '0:0:0:0:0:0:0:1') return true;
    const m = a.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    return !!m && m.slice(1).every((n) => Number(n) <= 255) && m[1] === '127';
}

/** A Host header as `{ hostname, port }` (hostname lower-case, an IPv6 one in brackets), or null when it is not one. */
export function parseHost(header) {
    const h = String(header ?? '').trim().toLowerCase();
    if (!h || h.length > 255) return null;
    let hostname;
    let rest;
    if (h.startsWith('[')) {
        const end = h.indexOf(']');
        if (end < 0) return null;
        hostname = h.slice(0, end + 1);
        rest = h.slice(end + 1);
        if (!/^\[[0-9a-f:.]+\]$/.test(hostname)) return null;
    } else {
        const at = h.indexOf(':');
        hostname = at < 0 ? h : h.slice(0, at);
        rest = at < 0 ? '' : h.slice(at);
        if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(hostname)) return null;
    }
    if (rest && !/^:\d{1,5}$/.test(rest)) return null;
    const port = rest ? Number(rest.slice(1)) : null;
    if (port !== null && (port < 1 || port > 65535)) return null;
    return { hostname, port };
}

/** The host the request names: Host in HTTP/1, `:authority` in HTTP/2 (Vite serves https over HTTP/2). */
export const hostHeader = (req) => {
    const h = req.headers.host ?? req.headers[':authority'];
    return typeof h === 'string' ? h : null;
};
const isH2 = (req) => req.httpVersionMajor === 2;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * May a request name this host? The local names always; then `allowedHosts` as Vite reads its own: an entry is a
 * host name, or `.example.test` for that name and every name under it. `true` (Vite's "allow any") is NOT taken
 * here: the note endpoint keeps its own check whatever Vite was told.
 */
export function hostAllowed(hostname, allowedHosts = []) {
    if (!hostname) return false;
    if (LOCAL_HOSTS.has(hostname) || hostname.endsWith('.localhost')) return true;
    if (!Array.isArray(allowedHosts)) return false;
    for (const raw of allowedHosts) {
        if (typeof raw !== 'string' || !raw.trim()) continue;
        const e = raw.trim().toLowerCase();
        if (e.startsWith('.')) { if (hostname === e.slice(1) || hostname.endsWith(e)) return true; }
        else if (hostname === e) return true;
    }
    return false;
}

/**
 * Did this request come from a page of this origin? Sec-Fetch-Site, when the browser sends it, must say same-origin;
 * Origin must be there, must not be "null", and must be exactly this server's own scheme (from the socket, never a
 * header) and Host.
 */
export function sameOriginRequest(req) {
    return sameOrigin({
        site: req.headers['sec-fetch-site'], origin: req.headers.origin, host: hostHeader(req),
        scheme: req.socket?.encrypted ? 'https' : 'http',
    });
}

/** The same test from its parts: `site` (Sec-Fetch-Site or undefined), `origin`, `host` (the Host header) and `scheme`. */
export function sameOrigin({ site, origin, host: named, scheme }) {
    if (site !== undefined && site !== null && site !== 'same-origin') return false;
    if (typeof origin !== 'string' || !origin || origin === 'null') return false;
    if (scheme !== 'http' && scheme !== 'https') return false;
    if (typeof named !== 'string') return false;
    const host = parseHost(named);
    if (!host) return false;
    let theirs;
    let ours;
    try {
        theirs = new URL(origin);
        ours = new URL(`${scheme}://${named.trim().toLowerCase()}`);
    } catch { return false; }
    if (theirs.username || theirs.password || (theirs.pathname !== '/' && theirs.pathname !== '') || theirs.search || theirs.hash) return false;
    if (origin.replace(/\/$/, '') !== theirs.origin) return false;
    return theirs.origin === ours.origin;
}

/* ---- the notes folder is never served ------------------------------------------------------------------------- */

/** The folder as the disk has it (links in its parents followed), even before it exists. */
function realish(p) {
    const tail = [];
    let at = p;
    for (let i = 0; i < 64; i++) {
        try { return join(realpathSync(at), ...tail.reverse()); } catch { /* not there yet: go up one */ }
        const up = dirname(at);
        if (up === at) break;
        tail.push(basename(at));
        at = up;
    }
    return p;
}

const under = (p, dir) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/**
 * Does this request target reach the notes folder? The path is read as written and as a URL parser normalises it
 * (an absolute-form target too), cut at `?` and `#` (so `?import`, `?raw`, `?url` change nothing), each %XX decoded
 * until nothing changes (a stray `%` kept as it is; a path Vite's own decodeURI would throw on is refused), with backslashes as slashes and runs of
 * slashes as one; then resolved against the project (and, for `/@fs/` and
 * `/@id/`, as a path on the disk) and compared, ignoring case, with the folder and the folder as the disk has it. A
 * `.devnotes` segment anywhere counts too, as Vite's own fs.deny pattern would.
 */
export function requestsNotesFolder(target, { root, notesDir, realNotesDir = null, realRoot = null }) {
    const raw = String(target ?? '');
    // Every reading of the target a server might take: as written, and as a URL parser normalises it (which drops
    // `seg/..` before anything is decoded, so `/%ZZ/../x` is `/x` to Vite). Any reading that reaches the folder counts.
    const readings = [];
    const asWritten = raw.split(/[?#]/)[0];
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) readings.push(asWritten);
    for (const make of [() => new URL(raw, 'http://x.invalid'), () => new URL(`http://x.invalid${asWritten.startsWith('/') ? '' : '/'}${asWritten}`)]) {
        try { readings.push(make().pathname); } catch { return true; }
    }
    const dirs = [notesDir, realNotesDir].filter(Boolean).map((d) => resolve(d).toLowerCase());
    const roots = [root, realRoot].filter(Boolean);
    for (const reading of readings) {
        // Vite reads a path with one decodeURI. A path that makes it throw is one whose meaning no reader agrees on,
        // so it is refused here (Vite answers it with an error of its own anyway).
        try { decodeURI(reading); } catch { return true; }
        const p = decodePath(reading);
        if (p === null) return true;
        if (p.split('/').some((seg) => seg.toLowerCase() === '.devnotes')) return true;
        const candidates = roots.map((r) => resolve(r, `.${p.startsWith('/') ? '' : '/'}${p}`));
        for (const pre of ['/@fs/', '/@id/']) {
            if (p.toLowerCase().startsWith(pre)) {
                const rest = p.slice(pre.length - 1);
                candidates.push(resolve('/', `.${rest}`));
                for (const r of roots) candidates.push(resolve(r, `.${rest}`));
            }
        }
        if (candidates.some((c) => dirs.some((d) => under(c.toLowerCase(), d)))) return true;
    }
    return false;
}

/**
 * A path with every %XX decoded, again and again until nothing changes (at most 8 rounds), backslashes as slashes
 * and runs of slashes as one. A run of escapes that is not UTF-8 is decoded byte by byte, so one bad escape never
 * stops the rest from being decoded, and a `%` that is not an escape is kept as it is (`50%off`). Null only when
 * escapes are still left after 8 rounds: refused rather than guessed.
 */
function decodePath(path) {
    let p = path;
    for (let i = 0; i < 8; i++) {
        const next = p.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
            try { return decodeURIComponent(run); } catch { return run.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))); }
        });
        if (next === p) return p.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
        p = next;
    }
    return null;
}

/* ---- answers ----------------------------------------------------------------------------------------------------- */

export const BASE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

function send(res, status, body, type, extra = {}) {
    if (res.headersSent) return;
    const bytes = Buffer.from(body);
    res.writeHead(status, { ...BASE_HEADERS, 'Content-Type': type, 'Content-Length': bytes.length, ...extra });
    res.end(bytes);
}
const json = (res, status, body, extra) => send(res, status, JSON.stringify(body), 'application/json; charset=utf-8', extra);
const notFound = (res) => send(res, 404, 'Not found.', 'text/plain; charset=utf-8');

/**
 * Answer 413 and stop the upload. HTTP/1: `Connection: close`, then the socket is destroyed once the answer is out.
 * HTTP/2: no Connection header (it is not allowed there); the stream is closed, the session and its other streams
 * are left alone.
 */
function refuseTooLarge(req, res, error) {
    const h2 = isH2(req);
    // HTTP/1 stops reading (the socket goes next). HTTP/2 lets what is already on its way drain unread, so the
    // connection's flow-control window is given back and the other streams on it keep moving.
    if (h2) req.resume(); else req.pause();
    json(res, 413, { error }, h2 ? {} : { Connection: 'close' });
    const stop = () => {
        if (h2) { const st = req.stream; if (st && !st.closed && !st.destroyed) st.close(); }
        else req.socket?.destroy();
    };
    if (res.writableFinished) stop(); else res.once('finish', stop);
}

/** What a body reader resolves with when the body went past the cap, or when the caller went away part-way. */
export const TOO_LARGE = Symbol('dev-notes: too large');
export const GONE = Symbol('dev-notes: gone');

/**
 * Read the body, counting as it comes. Resolves with the bytes; or TOO_LARGE once it has gone past the cap (reading
 * stops there), or GONE when the caller went away before the end (aborted, or the connection closed), so a dropped
 * upload never leaves a request waiting forever. Every listener is removed when it settles.
 */
function readBody(req, cap) {
    return new Promise((ok, fail) => {
        const chunks = [];
        let size = 0;
        let done = false;
        const settle = (v, e = null) => {
            if (done) return;
            done = true;
            req.off('data', onData);
            req.off('end', onEnd);
            req.off('error', onError);
            req.off('aborted', onGone);
            req.off('close', onGone);
            if (e) fail(e); else ok(v);
        };
        function onData(c) {
            size += c.length;
            if (size > cap) {
                // HTTP/1 stops reading (the socket goes once the 413 is out); HTTP/2 drains what is on its way.
                if (isH2(req)) req.resume(); else req.pause();
                settle(TOO_LARGE);
                return;
            }
            chunks.push(c);
        }
        function onEnd() { settle(Buffer.concat(chunks, size)); }
        function onError(e) { settle(null, e); }
        function onGone() { settle(GONE); }
        req.on('data', onData);
        req.once('end', onEnd);
        req.once('error', onError);
        req.once('aborted', onGone);
        req.once('close', onGone);
    });
}

/* ---- one note, whatever the server ----------------------------------------------------------------------------- */

/**
 * The checks on a note and the keeping of it, shared by the Connect handler and the fetch-style one. Made once per
 * handler: it resolves the notes folder (resolveNotesDir: DEV_NOTES_DIR, else `dir`, else `.devnotes` in `root`;
 * refused when it is a link, the project itself, or inside `forbidDirs`), so a bad folder throws now rather than at
 * the first note, and it holds the hourly brake.
 *
 * `keep(request)` takes what it needs from a request of either kind: `header(name)` (lower-case name; a string or
 * undefined), `scheme` ('http' or 'https', from the server, never a header), `readBody(cap)` (resolves with the bytes,
 * TOO_LARGE or GONE) and `authorize()` (resolves true to let the note in, a Response to answer with it, anything
 * else to refuse). Resolves with `{ status, body }` (`tooLarge: true` on a 413 for the size of the body, which the
 * Connect handler answers by closing the connection), `{ response }` (authorize's own), or null when the caller went
 * away.
 */
export function makeNoteKeeper({
    root = process.cwd(), dir = null, env = process.env, forbidDirs = [],
    maxNotes = MAX_NOTES_KEPT, perHour = NOTES_PER_HOUR, secretPaths = [], secretQueryPaths = [], ids = null,
    username = null, git = true, logger = console, now = () => new Date(),
    // The hourly brake, when the caller keeps one across keepers (the fetch-style handler does). Not documented.
    limit = null,
} = {}) {
    const notesDir = resolveNotesDir({ dir, root, env, forbidDirs });
    const where = { root: resolve(root), notesDir, realRoot: realish(resolve(root)), realNotesDir: realish(notesDir) };
    const E = noteErrors({ maxNotes, perHour });
    if (!limit) limit = makeRateLimit({ max: perHour });
    const rules = { secretPaths, secretQueryPaths, ids };
    const readGit = typeof git === 'function' ? git : git ? () => gitState({ cwd: root }) : async () => ({ commit: null, dirty: null });
    const answer = (status, body) => ({ status, body });

    async function keep({ header, scheme, readBody: read, authorize = null }) {
        if (!sameOrigin({ site: header('sec-fetch-site'), origin: header('origin'), host: header('host'), scheme })) return answer(403, { error: E.crossSite });
        if (header('x-dev-notes') !== '1') return answer(403, { error: E.crossSite });
        if (typeof authorize === 'function') {
            let verdict = false;
            try { verdict = await authorize(); } catch (e) {
                logger?.error?.('[dev-notes] authorize threw, so the note was refused:', e?.message || e);
                verdict = false;
            }
            if (typeof Response === 'function' && verdict instanceof Response) return { response: verdict };
            if (verdict !== true) return answer(403, { error: E.notAllowed });
        }
        const type = String(header('content-type') || '');
        if (!/^multipart\/form-data\s*;.*\bboundary=/i.test(type)) return answer(415, { error: E.unreadable });

        const declared = header('content-length');
        if (declared !== undefined && declared !== null) {
            if (!/^\d+$/.test(declared)) return answer(400, { error: E.unreadable });
            if (Number(declared) > MAX_BODY_BYTES) return { ...answer(413, { error: E.shotTooLarge }), tooLarge: true };
        }
        const body = await read(MAX_BODY_BYTES);
        if (body === GONE || body === null || body === undefined) return null;
        if (body === TOO_LARGE) return { ...answer(413, { error: E.shotTooLarge }), tooLarge: true };

        let form;
        try { form = await new Response(body, { headers: { 'content-type': type } }).formData(); } catch { return answer(400, { error: E.unreadable }); }

        const rawNote = form.get('note');
        if (rawNote !== null && typeof rawNote !== 'string') return answer(400, { error: E.unreadable });
        const note = String(rawNote ?? '').trim();
        if (!note) return answer(400, { error: E.empty });
        if (note.length > MAX_NOTE_CHARS) return answer(400, { error: E.noteTooLong });

        let raw = {};
        const ctx = form.get('context');
        if (ctx !== null && typeof ctx !== 'string') return answer(400, { error: E.unreadable });
        if (ctx) {
            if (ctx.length > MAX_CONTEXT_CHARS) return answer(400, { error: E.contextTooLarge });
            try { raw = JSON.parse(ctx); } catch { return answer(400, { error: E.unreadable }); }
        }

        let extra = null;
        const ex = form.get('extra');
        if (ex !== null && typeof ex !== 'string') return answer(400, { error: E.unreadable });
        if (ex) {
            if (ex.length > MAX_EXTRA_CHARS) return answer(400, { error: E.extraTooLarge });
            let parsed;
            try { parsed = JSON.parse(ex); } catch { return answer(400, { error: E.unreadable }); }
            extra = cleanExtra(parsed, rules);
        }

        let png = null;
        const shot = form.get('screenshot');
        if (typeof shot === 'string' && shot) return answer(400, { error: E.notPng });
        if (shot && typeof shot === 'object' && typeof shot.arrayBuffer === 'function') {
            // Measured on the bytes as well as the declared size: a part's `size` is the browser's word for it.
            if (shot.size > MAX_SHOT_BYTES) return answer(413, { error: E.shotTooLarge });
            png = new Uint8Array(await shot.arrayBuffer());
            if (png.length > MAX_SHOT_BYTES) return answer(413, { error: E.shotTooLarge });
            if (!png.length) png = null;
            else if (!isPng(png)) return answer(400, { error: E.notPng });
        }

        // Counted only once a note is whole, so a refused one does not use up the hour.
        if (!limit.take()) return answer(429, { error: E.tooMany });

        let state = { commit: null, dirty: null };
        try { state = { ...state, ...(await readGit()) }; } catch { /* no git: the note says so with null */ }

        try {
            const { name, doc } = await saveNote({
                dir: notesDir,
                note,
                context: cleanContext(raw, rules),
                png,
                username: typeof username === 'string' && username ? username.slice(0, 100) : null,
                commit: typeof state.commit === 'string' ? state.commit.slice(0, 64) : null,
                commitDirty: typeof state.dirty === 'boolean' ? state.dirty : null,
                extra,
                source: SOURCE,
                now: now(),
                maxNotes,
            });
            return answer(200, { ok: true, name, screenshot: !!doc.screenshot });
        } catch (e) {
            if (e?.folderFull) return answer(507, { error: E.folderFull });
            logger?.error?.('[dev-notes] could not keep a note:', e?.message || e);
            return answer(500, { error: E.notSaved });
        }
    }

    return { notesDir, where, limit, E, keep };
}

/* ---- the handler ----------------------------------------------------------------------------------------------- */

/**
 * Make the handler (the notes folder is resolved here, see makeNoteKeeper).
 *
 * Options: `root`, `dir`, `env`, `forbidDirs`; `allowedHosts` (more Host names, as Vite's server.allowedHosts);
 * `maxNotes` (500) and `perHour` (60); `secretPaths`, `secretQueryPaths` and `ids` (see core/rules.js);
 * `username` (null: games have no sign-in); `git` (true: read the commit and whether the tree is dirty at `root`;
 * false: neither; or a function returning `{ commit, dirty }`); `authorize` (`(req) => true` to let a note in, after
 * the origin checks and before the body is read, so it must not read the body; a Response is written out as it is;
 * anything else refuses it with 403; left out, every note that passes is taken);
 * `assets` (a map of `/__devnotes/<name>` to `{ type, body }`, fixed at startup); `base` (the site's base path,
 * Vite's `base`: '/' by default; the routes are under it, and the notes folder is looked for with it and without
 * it); `logger` (console).
 *
 * Returns the middleware, with `notesDir` and `limit` (the hourly brake) on it.
 */
export function createDevNotesHandler({
    allowedHosts = [], assets = {}, base = '/', authorize = null,
    // For the tests: how the caller's address is read. Not part of the documented options.
    remoteAddressOf = (req) => req.socket?.remoteAddress,
    ...options
} = {}) {
    const keeper = makeNoteKeeper(options);
    const { notesDir, where, limit, E } = keeper;
    const logger = options.logger === undefined ? console : options.logger;
    const basePath = normalizeBase(base);
    const files = new Map();
    for (const [name, a] of Object.entries(assets || {})) {
        if (!name.startsWith(ROUTE_PREFIX) || name === NOTE_ROUTE || !a || typeof a.type !== 'string') continue;
        files.set(name, { type: a.type, body: Buffer.from(a.body ?? '') });
    }

    async function keepNote(req, res) {
        const header = (name) => { const v = req.headers[name]; return Array.isArray(v) ? v.join(', ') : v; };
        const result = await keeper.keep({
            header: (name) => (name === 'host' ? hostHeader(req) ?? undefined : header(name)),
            scheme: req.socket?.encrypted ? 'https' : 'http',
            readBody: (cap) => readBody(req, cap),
            authorize: typeof authorize === 'function' ? () => authorize(req) : null,
        });
        if (!result) return undefined;
        if (result.response) {
            // The app's own answer, written out as it is (the same as the fetch-style handler answers).
            const r = result.response;
            const body = Buffer.from(await r.arrayBuffer());
            if (res.headersSent) return undefined;
            const headers = { ...BASE_HEADERS };
            for (const [k, v] of r.headers) if (k !== 'set-cookie') headers[k] = v;
            // Every Set-Cookie on its own line: Headers joins them into one when iterated in older runtimes.
            const cookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : (r.headers.get('set-cookie') ? [r.headers.get('set-cookie')] : []);
            if (cookies.length) headers['Set-Cookie'] = cookies;
            headers['Content-Length'] = body.length;
            res.writeHead(r.status, headers);
            return res.end(body);
        }
        if (result.tooLarge) return refuseTooLarge(req, res, result.body.error);
        return json(res, result.status, result.body);
    }

    function handler(req, res, next) {
        const pass = () => (typeof next === 'function' ? next() : notFound(res));
        const target = String(req.url || '/');
        // The target as it came, and with the base taken off (what Vite's own middleware looks up after its base step).
        const unbased = basePath === '/' ? target : target.startsWith(basePath) ? `/${target.slice(basePath.length)}` : null;
        if (requestsNotesFolder(target, where) || (unbased !== null && unbased !== target && requestsNotesFolder(unbased, where))) return notFound(res);
        if (unbased === null) return pass();
        const path = unbased.split(/[?#]/)[0];
        if (!path.startsWith(ROUTE_PREFIX)) return pass();

        if (!isLoopback(remoteAddressOf(req))) return notFound(res);
        const host = parseHost(hostHeader(req));
        if (!host || !hostAllowed(host.hostname, allowedHosts)) return notFound(res);

        if (path === NOTE_ROUTE) {
            if (req.method !== 'POST') return send(res, 405, 'Method not allowed.', 'text/plain; charset=utf-8', { Allow: 'POST' });
            return keepNote(req, res).catch((e) => {
                logger?.error?.('[dev-notes] the note handler failed:', e?.message || e);
                json(res, 500, { error: E.notSaved });
            });
        }
        const file = files.get(path);
        if (file && (req.method === 'GET' || req.method === 'HEAD')) {
            if (req.method === 'HEAD') {
                res.writeHead(200, { ...BASE_HEADERS, 'Content-Type': file.type, 'Content-Length': file.body.length });
                return res.end();
            }
            return send(res, 200, file.body, file.type);
        }
        return notFound(res);
    }
    handler.notesDir = notesDir;
    handler.limit = limit;
    return handler;
}
