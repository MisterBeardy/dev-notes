// The rules a dev note follows: its limits, its file names, the shortcut, and what is taken out of the page's address
// and its console errors before a note is kept. Also `@misterbeardy/dev-notes/rules`, for an app that wants the same
// scrubbing or limits (it carries none of the widget's build markers, so it may be imported anywhere).
//
// Pure: no node: imports and no DOM, so the browser widget, the Node handler, the CLI and the tests share one copy of
// every rule here. Storage is src/node/store.js.
//
// Ported from the original app. What was the app's own is an option here: the paths whose
// next segment is a credential (`secretPaths`, strings like '/share'), the paths whose whole query is one
// (`secretQueryPaths`), and the ids a page is about (`ids(path)`). Strings rather than regular expressions, so the
// same options can be handed to the browser as JSON.

/** The largest screenshot a note may carry (5 MB), and the note's own text. */
export const MAX_SHOT_BYTES = 5 * 1024 * 1024;
export const MAX_NOTE_CHARS = 2000;
/** The page's context as the browser sent it, before it is cleaned. */
export const MAX_CONTEXT_CHARS = 32 * 1024;
/** What the game adds about itself (`extra`: level, seed, fps), as the browser sent it. */
export const MAX_EXTRA_CHARS = 8 * 1024;
/** The whole request: the picture, the note, the context and the extra, with room for the form's own framing. */
export const MAX_BODY_BYTES = MAX_SHOT_BYTES + MAX_CONTEXT_CHARS * 4 + MAX_EXTRA_CHARS * 4 + MAX_NOTE_CHARS * 4 + 64 * 1024;
export const MAX_ERRORS = 20;
export const MAX_ERROR_CHARS = 500;
export const NOTES_PER_HOUR = 60;
/** The most notes a folder may hold, counting its top level only. Nothing is deleted to make room: a full folder
 *  refuses the next note until some are handled and moved. */
export const MAX_NOTES_KEPT = 500;
/** The version of the JSON a note is kept as. A note from the original app has no `schema` key and reads as version 1 too. */
export const NOTE_SCHEMA = 1;
/** The folder inside the notes folder that holds notes brought in from another host. */
export const PULLED_DIR = 'pulled';

/** "5 MB", for the sentences that name the limit. */
export const SHOT_LIMIT_WORDS = `${Math.round(MAX_SHOT_BYTES / (1024 * 1024))} MB`;

/** The refusals, worded once so the widget and the handler say the same thing. The two counts can be changed. */
export function noteErrors({ maxNotes = MAX_NOTES_KEPT, perHour = NOTES_PER_HOUR } = {}) {
    return {
        empty: 'Write a line first.',
        noteTooLong: `Keep a note under ${MAX_NOTE_CHARS} characters.`,
        shotTooLarge: `The screenshot is too large to send (over ${SHOT_LIMIT_WORDS}).`,
        notPng: 'The screenshot is not a PNG.',
        contextTooLarge: 'That note carried too much about the page.',
        extraTooLarge: 'That note carried too much from the game.',
        unreadable: 'That note could not be read.',
        crossSite: 'That note did not come from a page of this site.',
        notAllowed: 'The server did not let that note in.',
        tooMany: `That is ${perHour} notes this hour. Wait a while, then send it again.`,
        folderFull: `${maxNotes} notes are waiting here. Handle some, then send this one again.`,
        notSaved: 'The note could not be saved. Try again in a moment.',
    };
}
export const DEV_NOTE_ERRORS = noteErrors();

/* ---- what a note may say about the page ------------------------------------------------------------------------- */

// Query and hash keys whose value is a credential or a link someone was sent. Matched anywhere in the key, so
// `shareToken`, `session_id` and `api-key` all go.
// `key` counts as a word or a word's end, and so does `keys` (apiKey, api_key, x-api-key, key, apikey, privatekey, apiKeys;
// but not keyboard, monkey, monkeys); `code` counts when the name ends in it and says what kind of sent code it is
// (reset_code, verificationCode, mfaCode, SMSCode; not statusCode, errorCode, zipCode, presetCode), and `codeVerifier`;
// a bare `code` counts only in an address (an OAuth code comes back as `?code=`), never in free text, where it is an
// error's code (`"code":"P2002"`).
const SECRET_WORD = /token|share|session|secret|password|passwd|pwd|auth|sig|otp|cookie|jwt|bearer|invite/i;
const words = (k) => String(k).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
// A word run together with `key` (`apikey`, `APIKEY`, `privatekey`, `stripekey`) is a key too, except the English words
// that happen to end in "key". Judged per word, so `keyboard` (does not end in key) and `monkeyCount` stay.
const NOT_A_KEY = new Set(['monkey', 'donkey', 'turkey', 'hockey', 'jockey', 'whiskey', 'lackey', 'malarkey', 'turnkey', 'hotkey']);
const oneKey = (w) => w === 'key' || (w.endsWith('key') && !NOT_A_KEY.has(w));
const namesKey = (w) => oneKey(w) || (w.endsWith('keys') && oneKey(w.slice(0, -1)));
// A code someone was sent to prove who they are. The name must END in code (as its own word, or run together:
// `resetcode`) and a word before it must say what kind, matched as a whole word (verif… and confirm… as a word's
// start), so `presetCode`, `statusCode`, `errorCode`, `zipCode` and `colorCode` stay. Two words may make one kind
// (`twoFactorCode`). `auth` and `otp` are already secret words. PKCE's `codeVerifier` / `code_verifier` is one too.
const SENT_KINDS = new Set(['reset', 'mfa', '2fa', 'twofactor', 'sms', 'login', 'magic', 'pin', 'pass', 'security', 'access']);
const isSentKind = (w) => SENT_KINDS.has(w) || w.startsWith('verif') || w.startsWith('confirm');
function namesSentCode(w) {
    for (let i = 0; i < w.length - 1; i++) if (w[i] === 'code' && w[i + 1].startsWith('verif')) return true;
    const last = w[w.length - 1];
    if (!last || !last.endsWith('code')) return false;
    const before = w.slice(0, -1);
    if (last !== 'code') before.push(last.slice(0, -4));
    if (before.some(isSentKind)) return true;
    for (let i = 0; i < before.length - 1; i++) if (isSentKind(before[i] + before[i + 1])) return true;
    return false;
}
/** Does a key name a secret? `inAddress` adds a bare `code`. */
export function isSecretKey(k, { inAddress = false } = {}) {
    const name = String(k ?? '');
    if (SECRET_WORD.test(name)) return true;
    const w = words(name);
    if (w.some(namesKey)) return true;
    if (namesSentCode(w)) return true;
    return inAddress && name.trim().toLowerCase() === 'code';
}

// A run of 24 or more hex digits: a share token is often one, and so is any other hash worth hiding.
const LONG_HEX = /^[0-9a-f]{24,}$/i;
// Anything that looks like a long random value, wherever it is. A cuid (25 characters) is an id, not a secret, and is
// what makes a note reproducible (`/levels/<id>`), so only 32 or more is taken out of a PATH.
const LONG_RANDOM = /^[A-Za-z0-9_-]{24,}$/;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A path prefix as the caller wrote it ('/share', 'share/', '/share/'), as '/share'. Null when it is not one. */
function prefixOf(p) {
    if (typeof p !== 'string') return null;
    const s = `/${p.trim().replace(/^\/+|\/+$/g, '')}`;
    return s.length > 1 && s.length <= 200 && !/[\s?#]/.test(s) ? s : null;
}
const prefixes = (list) => (Array.isArray(list) ? list.map(prefixOf).filter(Boolean) : []);

function stripParams(qs) {
    const p = new URLSearchParams(qs);
    const out = new URLSearchParams();
    for (const [k, v] of p) {
        if (isSecretKey(k, { inAddress: true })) out.append(k, '[removed]');
        else if ((LONG_RANDOM.test(v) && v.length >= 32) || LONG_HEX.test(v)) out.append(k, '[removed]');
        else out.append(k, v.slice(0, 200));
    }
    const s = out.toString();
    return s ? `?${s}` : '';
}

/**
 * The page's address with anything secret taken out: the segment after any of `secretPaths` (as `:token`), the whole
 * query on any of `secretQueryPaths`, any query or hash value whose key names a token, a session, a key or an invite,
 * and any long random-looking value. Returns path, query and hash separately and as one string. Never throws: an
 * address it cannot read comes back as "/".
 */
export function stripAddress({ pathname = '/', search = '', hash = '' } = {}, { secretPaths = [], secretQueryPaths = [] } = {}) {
    let path = typeof pathname === 'string' && pathname.startsWith('/') && !pathname.startsWith('//') ? pathname.slice(0, 500) : '/';
    for (const pre of prefixes(secretPaths)) path = path.replace(new RegExp(`^${escapeRe(pre)}/[^/]+`), `${pre}/:token`);
    path = path.split('/').map((seg) => ((LONG_RANDOM.test(seg) && seg.length >= 32) || LONG_HEX.test(seg) ? ':redacted' : seg)).join('/');
    let query = '';
    const wholeQuery = prefixes(secretQueryPaths).some((pre) => path === pre || path === `${pre}/`);
    if (wholeQuery) query = search && String(search) !== '?' ? '?[removed]' : '';
    else { try { query = stripParams(String(search || '').replace(/^\?/, '')); } catch { query = ''; } }
    let h = String(hash || '').replace(/^#/, '');
    if (h.includes('=')) { try { h = stripParams(h).replace(/^\?/, ''); } catch { h = ''; } }
    else if (!/^[\w.-]{0,64}$/.test(h) || (LONG_RANDOM.test(h) && h.length >= 32)) h = h ? '[removed]' : '';
    const hashOut = h ? `#${h}` : '';
    return { path, query, hash: hashOut, url: `${path}${query}${hashOut}` };
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);

// `key=value` and `"key": "value"` (either quote) inside free text; the key is judged by isSecretKey.
const KEY_EQ = /([\w.-]+)=([^\s&#"'`]+)/g;
const KEY_JSON = /((["'])([\w.-]+)\2\s*:\s*)(["'])((?:\\.|(?!\4).)*)\4/g;

/** Free text from the page (an error line, the title) with the same things taken out as from the address. */
export function scrubText(s, { secretPaths = [], secretQueryPaths = [] } = {}) {
    let out = String(s);
    for (const pre of prefixes(secretPaths)) out = out.replace(new RegExp(`${escapeRe(pre)}/[^\\s/?#"'\`]+`, 'g'), `${pre}/:token`);
    for (const pre of prefixes(secretQueryPaths)) out = out.replace(new RegExp(`(${escapeRe(pre)}/?\\?)[^\\s#"'\`]+`, 'g'), '$1[removed]');
    return out
        .replace(KEY_JSON, (all, head, _q, k) => (isSecretKey(k) ? `${head}"[removed]"` : all))
        .replace(KEY_EQ, (all, k) => (isSecretKey(k) ? `${k}=[removed]` : all))
        .replace(/[0-9a-f]{24,}/gi, ':redacted')
        .replace(/[A-Za-z0-9_-]{32,}/g, ':redacted');
}
const num = (v) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : null);

/**
 * The ids a note's page is about, from its (already stripped) path, by the caller's `ids` hook. Only short string
 * values are kept, at most 10. No hook, or a hook that throws, gives `{}`.
 */
export function pageIds(path, ids = null) {
    if (typeof ids !== 'function') return {};
    let got;
    try { got = ids(path); } catch { return {}; }
    const out = {};
    if (!got || typeof got !== 'object' || Array.isArray(got)) return out;
    for (const [k, v] of Object.entries(got).slice(0, 10)) {
        if (/^[A-Za-z][\w-]{0,39}$/.test(k) && typeof v === 'string' && v && v.length <= 100) out[k] = v;
    }
    return out;
}

/**
 * What the picture was made from, as the widget reports it: `dom` (the page's own elements were drawn), `webgl`
 * (how many attached WebGL canvases were drawn) and `method` (a short word for how). Null when nothing usable came.
 */
export function cleanCapture(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const dom = typeof raw.dom === 'boolean' ? raw.dom : null;
    const w = Number(raw.webgl);
    const webgl = Number.isInteger(w) && w >= 0 && w <= 64 ? w : null;
    const method = typeof raw.method === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(raw.method) ? raw.method : null;
    if (dom === null && webgl === null && method === null) return null;
    return { dom, webgl, method };
}

/**
 * The context the browser sent, reduced to known fields of known types and lengths. The address is stripped again
 * here (the widget strips it too, but the server is the one that stores it). Which commit is serving is NOT taken
 * from here: the handler reads it itself.
 */
export function cleanContext(raw, { secretPaths = [], secretQueryPaths = [], ids = null } = {}) {
    const opts = { secretPaths, secretQueryPaths };
    const c = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const addr = stripAddress({ pathname: str(c.path, 500) || '/', search: str(c.query, 2000) || '', hash: str(c.hash, 500) || '' }, opts);
    const theme = c.theme === 'light' || c.theme === 'dark' ? c.theme : null;
    const errors = Array.isArray(c.errors)
        ? c.errors.filter((e) => typeof e === 'string').slice(-MAX_ERRORS).map((e) => scrubText(e.slice(0, MAX_ERROR_CHARS), opts))
        : [];
    return {
        url: addr.url,
        path: addr.path,
        query: addr.query,
        hash: addr.hash,
        ids: pageIds(addr.path, ids),
        title: c.title == null ? null : scrubText(str(c.title, 200) ?? '', opts),
        // The dialog or panel open on the page when the note was started, by its accessible name.
        panel: c.panel == null ? null : scrubText(str(c.panel, 200) ?? '', opts),
        window: { width: num(c.width), height: num(c.height), dpr: num(c.dpr) },
        theme,
        // The commit the PAGE was built from, which can lag the server's (a tab left open across a pull).
        pageCommit: str(c.pageCommit, 64),
        errors,
        screenshotError: str(c.screenshotError, 300),
        capture: cleanCapture(c.capture),
    };
}

/**
 * What the game said about itself (`extra: () => ({ level, seed, fps })`), reduced to plain JSON: objects, arrays,
 * strings (scrubbed, at most 500 characters), finite numbers, booleans and null, at most 6 levels deep, 50 items to
 * an array and 200 values in all. A key that names a secret keeps its place with "[removed]". Anything else (a
 * function, a class instance's methods, a cycle) is dropped. Returns null when the result is not an object or is
 * over MAX_EXTRA_CHARS as JSON.
 */
export function cleanExtra(raw, { secretPaths = [], secretQueryPaths = [] } = {}) {
    const opts = { secretPaths, secretQueryPaths };
    let budget = 200;
    const seen = new Set();
    const walk = (v, depth) => {
        if (budget-- <= 0) return undefined;
        if (v === null) return null;
        if (typeof v === 'string') return scrubText(v.slice(0, 500), opts);
        if (typeof v === 'number') return Number.isFinite(v) ? v : null;
        if (typeof v === 'boolean') return v;
        if (typeof v !== 'object' || depth >= 6 || seen.has(v)) return undefined;
        seen.add(v);
        let out;
        if (Array.isArray(v)) {
            out = [];
            for (const item of v.slice(0, 50)) { const w = walk(item, depth + 1); if (w !== undefined) out.push(w); }
        } else {
            out = {};
            for (const [k, item] of Object.entries(v)) {
                if (budget <= 0) break;
                const key = String(k).slice(0, 100);
                // defineProperty, so a key called "__proto__" is a key and never the object's prototype.
                const put = (val) => Object.defineProperty(out, key, { value: val, enumerable: true, writable: true, configurable: true });
                if (isSecretKey(key)) { budget--; put('[removed]'); continue; }
                const w = walk(item, depth + 1);
                if (w !== undefined) put(w);
            }
        }
        seen.delete(v);
        return out;
    };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = walk(raw, 0);
    if (!out || typeof out !== 'object') return null;
    return JSON.stringify(out).length <= MAX_EXTRA_CHARS ? out : null;
}

/**
 * What the widget sends, built in the browser from what it can see. `loc` is `window.location` (or a stand-in);
 * the address is stripped before it leaves the page.
 */
export function pageContext({ loc, title = '', panel = null, width, height, dpr, theme = null, pageCommit = null, errors = [], screenshotError = null, capture = null }, opts = {}) {
    const addr = stripAddress({ pathname: loc?.pathname, search: loc?.search, hash: loc?.hash }, opts);
    return {
        path: addr.path, query: addr.query, hash: addr.hash, title: String(title || '').slice(0, 200),
        panel: panel ? String(panel).slice(0, 200) : null,
        width, height, dpr, theme, pageCommit,
        errors: errors.slice(-MAX_ERRORS),
        screenshotError,
        capture,
    };
}

/** One console error as a line of text: an Error's name and message (no stack), anything else as best it can be. */
export function errorLine(args) {
    const part = (a) => {
        if (a instanceof Error) return `${a.name}: ${a.message}`;
        if (typeof a === 'string') return a;
        try { return JSON.stringify(a); } catch { return String(a); }
    };
    return (Array.isArray(args) ? args : [args]).map(part).join(' ').slice(0, MAX_ERROR_CHARS);
}

/** Keep the last MAX_ERRORS lines, newest last. */
export const pushError = (list, line) => [...list, line].slice(-MAX_ERRORS);

/* ---- file names ------------------------------------------------------------------------------------------------- */

/** A filename-safe slug from the note's first words: a-z, 0-9 and single hyphens, at most 40 characters. */
export function noteSlug(note) {
    const s = String(note ?? '')
        .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40)
        .replace(/-+$/, '');
    return s || 'note';
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** YYYYMMDD-HHMMSS-mmm in UTC: a name sorts by time on every host, whatever its zone. */
export function noteStamp(date = new Date()) {
    const d = new Date(date);
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}-${pad(d.getUTCMilliseconds(), 3)}`;
}

/** The base name (no extension) of a note's two files: time, then a few words, then `n` when a name was taken. */
export function noteBaseName(date, note, n = 1) {
    return `${noteStamp(date)}-${noteSlug(note)}${n > 1 ? `-${n}` : ''}`;
}

/** Is this a base name this package made? Nothing else in the folder is ever read or written by name. */
const NOTE_NAME = /^\d{8}-\d{6}-\d{3}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isNoteName = (s) => typeof s === 'string' && s.length <= 80 && NOTE_NAME.test(s);

/* ---- the shortcut ------------------------------------------------------------------------------------------------- */

/**
 * Does this key event open the note box? Alt+N, by the KEY'S POSITION (`code`), because Alt+N on a Mac types "˜" and
 * `key` would never be "n". No Ctrl, Cmd or Shift with it, so Ctrl+Alt+N and the like stay the browser's and the
 * system's.
 */
export function isNoteShortcut(e) {
    if (!e || e.ctrlKey || e.metaKey || e.shiftKey) return false;
    return e.code === 'KeyN' && !!e.altKey;
}

/* ---- checks on the request ---------------------------------------------------------------------------------------- */

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Is this a PNG? The 8-byte signature followed by an IHDR chunk, which every PNG starts with. */
export function isPng(bytes) {
    if (!bytes || bytes.length < 24) return false;
    for (let i = 0; i < PNG_SIG.length; i++) if (bytes[i] !== PNG_SIG[i]) return false;
    return bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52; // "IHDR"
}

/**
 * At most `max` notes in any `windowMs`. In memory, per handler: it is a brake on a stuck key or a loop, not a
 * security boundary.
 */
export function makeRateLimit({ max = NOTES_PER_HOUR, windowMs = 60 * 60 * 1000 } = {}) {
    let times = [];
    return {
        take(now = Date.now()) {
            times = times.filter((t) => now - t < windowMs);
            if (times.length >= max) return false;
            times.push(now);
            return true;
        },
        reset() { times = []; },
    };
}

/* ---- a note read back, and a note handled ------------------------------------------------------------------------- */

/** Why a note's two files (bytes) cannot be kept as a note, or null. The same rule the original app's pull applies. */
export function checkNoteFiles({ json, png }) {
    if (!json || !json.length) return 'its JSON was empty (still being written)';
    let doc;
    try { doc = JSON.parse(new TextDecoder().decode(json)); } catch { return 'its JSON could not be read'; }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return 'its JSON is not a note';
    if (typeof doc.note !== 'string') return 'its JSON has no note';
    if (png && !isPng(png)) return 'its picture is not a PNG';
    return null;
}

export const MAX_SUMMARY_CHARS = 300;

/** The one line written into a handled note: trimmed, one line, 1 to 300 characters. Null when it cannot be. */
export function summaryLine(s) {
    const line = String(s ?? '').replace(/\s+/g, ' ').trim();
    if (!line || line.length > MAX_SUMMARY_CHARS) return null;
    return line;
}

/** A note's JSON with the handled flag, its summary and when. Throws when it is already handled, unless `again`. */
export function markedDoc(doc, summary, { now = new Date(), again = false } = {}) {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('not a note');
    if (doc.processed === true && !again) throw new Error('that note is already marked processed');
    const line = summaryLine(summary);
    if (!line) throw new Error(`a summary is one line of 1 to ${MAX_SUMMARY_CHARS} characters`);
    return { ...doc, processed: true, summary: line, processedAt: new Date(now).toISOString() };
}
