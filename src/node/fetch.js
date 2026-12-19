// The note endpoint as a fetch-style handler, `(request: Request) => Response`: for a server whose routes take a web
// Request, such as a Next.js App Router route handler, where the Connect handler cannot be mounted.
//
//   // app/api/dev-notes/route.js, with "dev": "next dev -H 127.0.0.1" in package.json (loopback only)
//   export async function POST(request) {
//       if (process.env.NODE_ENV === 'development') {
//           const { handleNoteRequest } = await import('@misterbeardy/dev-notes/node');
//           return handleNoteRequest(request, { allowUnknownRemote: true });
//       }
//       return new Response('Not found.', { status: 404 });
//   }
//
// It takes a note exactly as the Connect handler does (makeNoteKeeper in handler.js: same origin, X-Dev-Notes: 1,
// multipart under the size cap, a real PNG, the hourly brake and the folder's cap, file names from the store), and in
// front of that asks the same questions about who is asking:
//
// - Is this machine asking? A Request carries no socket, so the caller's address comes from `remoteAddress`: a
//   string, or `(request) => string` (may be async), taken from somewhere the app trusts (never a header such as
//   X-Forwarded-For, which the caller writes). An address that is not loopback gets 404. An unknown one (no
//   `remoteAddress`, or it gave nothing) gets 404 too, unless the app says `allowUnknownRemote: true`, which it may
//   only say when the server listens on loopback alone (`next dev -H 127.0.0.1`), so nothing else can reach it: the
//   Host and Origin checks stop a page in a browser, not a program on another machine, which writes any headers it
//   likes. A warning is logged once when it is on.
// - Does it name a local host? The Host header must be localhost, *.localhost, 127.0.0.1, [::1] or one of
//   `allowedHosts`: the same DNS-rebinding wall.
// - Does the request reach the notes folder? 404, whatever the route (a catch-all route included).
// - Is this a production server? With NODE_ENV=production (from `env`, process.env by default) it answers 404 to
//   everything unless `allowProduction: true`: a route left in a production build takes no notes.
//
// `authorize(request)` is the app's own check (its sign-in, a CSRF header the page sends through mount()'s
// `headers`), run after the origin checks and before the body is read: resolve `true` to let the note in, a Response
// to answer with it, anything else (or a throw) to refuse with 403. It must not read the request's body: the
// handler reads it next.

import { readFileSync } from 'node:fs';
import {
    makeNoteKeeper, requestsNotesFolder, isLoopback, parseHost, hostAllowed, BASE_HEADERS, TOO_LARGE, GONE,
} from './handler.js';
import { resolveNotesDir } from './store.js';
import { makeRateLimit, NOTES_PER_HOUR } from '../core/rules.js';

const jsonResponse = (status, body, extra = {}) => new Response(JSON.stringify(body), {
    status, headers: { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...extra },
});
const textResponse = (status, body, extra = {}) => new Response(body, {
    status, headers: { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', ...extra },
});
const notFound = () => textResponse(404, 'Not found.');

/** A web body, counted as it comes: the bytes, TOO_LARGE (reading stops and the stream is cancelled) or GONE. */
async function readWebBody(request, cap) {
    if (!request.body) return Buffer.alloc(0);
    const reader = request.body.getReader();
    const chunks = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > cap) {
                reader.cancel().catch(() => {});
                return TOO_LARGE;
            }
            chunks.push(value);
        }
    } catch {
        return GONE;
    }
    return Buffer.concat(chunks, size);
}

/** Who is asking, by `remoteAddress` (a string, or a function of the request); null when it cannot say. */
async function addressOf(request, remoteAddress) {
    try {
        const a = typeof remoteAddress === 'function' ? await remoteAddress(request) : remoteAddress;
        return typeof a === 'string' && a.trim() ? a.trim() : null;
    } catch {
        return null;
    }
}

// Once per logger (console unless the app gives one), so a route called on every note says it once.
const warnedLoggers = new WeakSet();
function warnUnknownRemote(opts) {
    if (opts.allowUnknownRemote !== true) return;
    const logger = (opts.logger === undefined || opts.logger === null) ? console : opts.logger;
    if (typeof logger !== 'object' && typeof logger !== 'function') return;
    if (warnedLoggers.has(logger)) return;
    warnedLoggers.add(logger);
    const warn = typeof logger?.warn === 'function' ? logger.warn.bind(logger) : console.warn;
    warn('[dev-notes] allowUnknownRemote is on: notes are taken from any caller whose address is unknown. '
        + 'That is safe only while the server listens on 127.0.0.1 alone (`next dev -H 127.0.0.1`).');
}

/**
 * The questions asked of every request before anything else, and before the notes folder is even looked at: not
 * production, this machine, a local Host. A Response to answer with, or null to go on.
 */
async function gate(request, opts) {
    const env = opts.env || process.env;
    if (env.NODE_ENV === 'production' && opts.allowProduction !== true) return notFound();
    try { new URL(request.url); } catch { return notFound(); }
    warnUnknownRemote(opts);
    const address = await addressOf(request, opts.remoteAddress);
    if (address === null ? opts.allowUnknownRemote !== true : !isLoopback(address)) return notFound();
    const host = parseHost(request.headers.get('host'));
    if (!host || !hostAllowed(host.hostname, opts.allowedHosts || [])) return notFound();
    return null;
}

const schemeOf = (request) => {
    try { return new URL(request.url).protocol.replace(/:$/, ''); } catch { return null; }
};

/**
 * A handler for one route: `(request) => Promise<Response>`. The notes folder is resolved here, so a bad one throws
 * now. Options: those of createDevNotesHandler that are about a note (`root`, `dir`, `env`, `forbidDirs`,
 * `maxNotes`, `perHour`, `secretPaths`, `secretQueryPaths`, `ids`, `username`, `git`, `logger`), `allowedHosts`,
 * and `remoteAddress`, `allowUnknownRemote`, `allowProduction` and `authorize` (the top of this file).
 */
export function createNoteRequestHandler(opts = {}) {
    const keeper = makeNoteKeeper(keeperOptions(opts));
    return async (request) => (await gate(request, opts)) || answerNote(request, opts, keeper);
}

const limits = (globalThis[Symbol.for('@misterbeardy/dev-notes:limits')] ??= new Map());

/**
 * One request, with the options given each time (a route handler that is a plain function). The hourly brake is
 * kept per notes folder across calls, and across a module reloaded by the dev server, so it means what it says.
 */
export async function handleNoteRequest(request, opts = {}) {
    // Who is asking comes first: a caller from elsewhere gets 404 with no work on the disk and nothing logged.
    const refused = await gate(request, opts);
    if (refused) return refused;
    const o = keeperOptions(opts);
    let notesDir;
    try { notesDir = resolveNotesDir({ dir: o.dir, root: o.root, env: o.env, forbidDirs: o.forbidDirs }); } catch (e) {
        (opts.logger === undefined ? console : opts.logger)?.error?.(`[dev-notes] ${e.message}: dev notes are off.`);
        return jsonResponse(500, { error: 'Dev notes are off: the notes folder was refused (the server log says why).' });
    }
    const perHour = o.perHour ?? NOTES_PER_HOUR;
    const key = `${notesDir}\0${perHour}`;
    let limit = limits.get(key);
    if (!limit) { limit = makeRateLimit({ max: perHour }); limits.set(key, limit); }
    return answerNote(request, opts, makeNoteKeeper({ ...o, limit }));
}

function keeperOptions(opts) {
    const {
        allowedHosts, remoteAddress, allowUnknownRemote, allowProduction, authorize, ...rest
    } = opts;
    return { root: process.cwd(), ...rest };
}

/**
 * authorize()'s own Response, with no-store and nosniff added where it set none of its own (as every other answer
 * has them, and as the Connect handler already writes it out).
 */
function withBaseHeaders(response) {
    const headers = new Headers(response.headers);
    let changed = false;
    for (const [k, v] of Object.entries(BASE_HEADERS)) if (!headers.has(k)) { headers.set(k, v); changed = true; }
    if (!changed) return response;
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** After the gate: the notes folder is never served, then the note itself. */
async function answerNote(request, opts, keeper) {
    if (requestsNotesFolder(new URL(request.url).pathname, keeper.where)) return notFound();
    if (request.method !== 'POST') return textResponse(405, 'Method not allowed.', { Allow: 'POST' });
    const logger = opts.logger === undefined ? console : opts.logger;
    try {
        const result = await keeper.keep({
            header: (name) => request.headers.get(name) ?? undefined,
            scheme: schemeOf(request),
            readBody: (cap) => readWebBody(request, cap),
            authorize: typeof opts.authorize === 'function' ? () => opts.authorize(request) : null,
        });
        if (!result) return jsonResponse(400, { error: keeper.E.unreadable });
        if (result.response) return withBaseHeaders(result.response);
        return jsonResponse(result.status, result.body);
    } catch (e) {
        logger?.error?.('[dev-notes] the note handler failed:', e?.message || e);
        return jsonResponse(500, { error: keeper.E.notSaved });
    }
}

let keysBody = null;
/** The key listener (dist/keys.js), the classic script that goes first in <head>. */
export function keysScript() {
    keysBody ??= readFileSync(new URL('../../dist/keys.js', import.meta.url), 'utf8');
    return keysBody;
}

/**
 * The key listener as a response, behind the same questions as a note (this machine, a local host, not production):
 * for a page that wants its keys first and can put `<script src="…">` first in its <head> (README, "Any page").
 */
export async function handleKeysRequest(request, opts = {}) {
    const refused = await gate(request, opts);
    if (refused) return refused;
    if (request.method !== 'GET' && request.method !== 'HEAD') return textResponse(405, 'Method not allowed.', { Allow: 'GET, HEAD' });
    const body = keysScript();
    return new Response(request.method === 'HEAD' ? null : body, {
        status: 200,
        headers: { ...BASE_HEADERS, 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': String(Buffer.byteLength(body)) },
    });
}
