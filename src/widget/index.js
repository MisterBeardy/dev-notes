// The note widget, in the page, without a framework. The Vite plugin serves it (built into dist/widget.js) at
// /__devnotes/widget.js, as the first module in <head>, and only under `vite` in development: never in a build. Any
// other page (a Next.js app, say) imports the same file as `@misterbeardy/dev-notes/widget` and calls mount() itself,
// behind a development-only check (README, "Any page").
//
// Content-Security-Policy: no inline script, no eval, no style attribute set from script. The look is one
// constructable stylesheet (document.adoptedStyleSheets, which a CSP does not govern), or, where a browser has none,
// one <style> element (given `nonce` when the page passes one). The picture needs `img-src data: blob:` and the note
// `connect-src` to reach the endpoint (README, "A strict Content-Security-Policy").
//
// Alt+N (or the small Note button, bottom left unless `corner` says otherwise) takes a picture of the window FIRST, then opens a box to write one
// line about it. Enter sends, Shift+Enter is a new line, Esc closes. Send keeps the note, the picture and the page's
// context in the server's notes folder (POST /__devnotes/note, or the page's own endpoint). An answer that is a
// redirect (a signed-out session sent to a login page) is not followed: the box says so and keeps the text.
//
// While the box is open it has the keyboard and the mouse: keys.js stops every keydown and keypress before the game
// sees it (keyup always passes, so a held key is seen coming up), and the box stops pointer, mouse, wheel, touch and
// context-menu events from bubbling out of it to the game's document and window listeners. The box is a modal
// <dialog>, so the page under it is inert. On open the pointer lock is released and every attach()'s onOpen runs; on
// close, onClose.

import { installKeys } from './keys.js';
import { takePicture } from './capture.js';
import { STYLE } from './style.js';
import {
    pageContext, cleanExtra, errorLine, pushError, noteErrors, MAX_NOTE_CHARS, MAX_SHOT_BYTES,
} from '../core/rules.js';

/** On globalThis while the widget runs. The build guard fails any build that contains this name. */
export const SENTINEL = '__devnotes_widget__';
const CONFIG = '__devnotes_config__';
const QUEUE = '__devNotesQueue';
/** What the box says when the endpoint answered with a redirect, as a signed-out session gets (to a login page). */
const SIGNED_OUT = 'The note was not kept: you may be signed out. Sign in again, then send it.';
/** Headers a page may not set on the note request: the browser's own, and the one that marks it as ours. */
const FIXED_HEADERS = new Set(['content-type', 'content-length', 'x-dev-notes', 'host', 'origin', 'cookie']);

/** The box's sample text when the page gives none: worded for any page, not only a game. */
export const DEFAULT_PLACEHOLDER = "What's wrong here, or what should change?";
/** The corners the Note button can sit in. */
export const CORNERS = ['bottom-left', 'bottom-right', 'top-left', 'top-right'];

/** The box's sample text: the page's own string (an empty one for none, cut to 200 characters), else the default. */
export function placeholderText(placeholder) {
    if (typeof placeholder !== 'string') return DEFAULT_PLACEHOLDER;
    return placeholder.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200);
}

/** The corner the Note button sits in: one of CORNERS, else 'bottom-left' (where it always was). */
export function cornerOf(corner) {
    return CORNERS.includes(corner) ? corner : 'bottom-left';
}

/** Where "Note kept." shows: 'corner' (in the button's place, as before this option) or 'top' (the top of the window). */
export function toastPlace(toast) {
    return toast === 'corner' ? 'corner' : 'top';
}

/**
 * A colour the page asked for (`accent`, `accentText`), or null for none. A string of at most 100 characters with no
 * `;`, braces or angle brackets, that the browser takes as a colour where it can say (CSS.supports): `#2563eb`,
 * `rgb(…)`, `oklch(…)`, `var(--brand)` (CSS.supports passes anything with var() in it, so that is taken as given). It
 * is set as a property value through the CSSOM, never written into CSS text.
 */
export function colourValue(value, supports = globalThis.CSS?.supports?.bind(globalThis.CSS)) {
    if (typeof value !== 'string') return null;
    const v = value.trim();
    if (!v || v.length > 100 || /[;{}<>\\]/.test(v)) return null;
    if (typeof supports === 'function') {
        try { if (!supports('color', v)) return null; } catch { return null; }
    }
    return v;
}

/** The extra headers a page asked for, as a plain object of strings; anything else is dropped. */
export function extraHeaders(headers) {
    const out = {};
    if (!headers || typeof headers !== 'object') return out;
    const entries = typeof headers.entries === 'function' && !Array.isArray(headers) ? [...headers.entries()] : Object.entries(headers);
    for (const [k, v] of entries) {
        const name = String(k).trim();
        if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name) || FIXED_HEADERS.has(name.toLowerCase())) continue;
        if (typeof v !== 'string' && typeof v !== 'number') continue;
        const value = String(v);
        if (/[\r\n\0]/.test(value)) continue;
        out[name] = value;
    }
    return out;
}

/** The test for the shortcut: Alt+N (`true` or left out), never (`false`), or the page's own `(event) => boolean`. */
export function shortcutTest(shortcut, fallback) {
    if (shortcut === false || shortcut === null) return () => false;
    if (typeof shortcut === 'function') return shortcut;
    return fallback;
}

/**
 * The widget's look on the page: an adopted stylesheet where the browser has them, else one <style>. `colours` are
 * the page's accent (`--dn-accent`, `--dn-on-accent`), set through the CSSOM on one more rule at the end of the sheet,
 * so a value is never parsed as CSS text and no style attribute is written.
 */
function addStyle(nonce, colours) {
    const doc = document;
    const paint = (sheet) => {
        const set = Object.entries(colours).filter(([, v]) => v);
        if (!sheet || !set.length) return;
        try {
            const rule = sheet.cssRules[sheet.insertRule('.dn-dock, .dn-box, .dn-toast {}', sheet.cssRules.length)];
            for (const [name, v] of set) rule.style.setProperty(name, v);
        } catch { /* the default accent stays */ }
    };
    try {
        if (typeof CSSStyleSheet === 'function' && Array.isArray(doc.adoptedStyleSheets) && 'replaceSync' in CSSStyleSheet.prototype) {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(STYLE);
            paint(sheet);
            doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
            return () => { doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((x) => x !== sheet); };
        }
    } catch { /* fall back to an element */ }
    const style = el('style', { 'data-dev-notes': true });
    if (typeof nonce === 'string' && nonce) style.nonce = nonce;
    style.textContent = STYLE;
    doc.head.append(style);
    paint(style.sheet);
    return () => style.remove();
}

const STOPPED_EVENTS = ['pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup', 'mousemove', 'click', 'dblclick',
    'auxclick', 'wheel', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'contextmenu'];

function el(tag, attrs = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'className') e.className = v;
        else if (k === 'text') e.textContent = v;
        else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children) if (c) e.append(c);
    return e;
}

/** The accessible name of a dialog or panel open on the page (not ours), so a note can be read against it. */
function openPanel() {
    const found = [...document.querySelectorAll('dialog[open], [role="dialog"], [aria-modal="true"]')]
        .filter((d) => !d.closest('[data-dev-notes]') && d.getClientRects().length > 0 && getComputedStyle(d).visibility !== 'hidden')
        .at(-1);
    if (!found) return null;
    const by = found.getAttribute('aria-labelledby');
    const named = by ? by.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ').trim() : '';
    return (found.getAttribute('aria-label') || named || found.querySelector('h1, h2, h3')?.textContent || '').trim().slice(0, 200) || null;
}

/**
 * Start the widget. Under Vite the plugin passes `config`; any other page passes its own:
 *
 * - `endpoint`: where notes are sent, on this page's own origin ('/__devnotes/note', Vite's route).
 * - `commit`: the commit the page was built from, kept as the note's `pageCommit` (null).
 * - `button`: show the small Note button in the corner (true).
 * - `corner`: which corner the button sits in: 'bottom-left' (the default), 'bottom-right', 'top-left', 'top-right'.
 * - `toast`: where "Note kept." shows: 'top' of the window (the default) or 'corner', in the button's place.
 * - `placeholder`: the box's sample text (DEFAULT_PLACEHOLDER); '' for none.
 * - `accent`, `accentText`: the box's accent colour and the text on it (the Send button), as CSS colours. Left out,
 *   `--dev-notes-accent` / `--dev-notes-on-accent` on the page, else the package's orange.
 * - `shortcut`: true for Alt+N, false for none (the button only), or `(keydownEvent) => boolean`.
 * - `headers`: more headers for the note request, such as a CSRF token the app's `authorize` checks. Content-Type,
 *   Content-Length, Origin, Cookie, Host and X-Dev-Notes are the browser's or the widget's and are never replaced.
 * - `nonce`: for the one <style> element, only in a browser without constructable stylesheets.
 * - `secretPaths`, `secretQueryPaths`, `maxNotes`, `perHour`: as the endpoint's (core/rules.js).
 *
 * Returns `{ unmount, attach, open, close }`. Mounting again while one is mounted returns that one and ignores the new
 * options. unmount() takes every part away; the key listener stays but takes nothing until the next mount(), and the
 * renderers attached so far are kept for it.
 */
export function mount(config = {}) {
    const g = globalThis;
    if (g[SENTINEL]) return g[SENTINEL].api;
    if (typeof document === 'undefined' || !document.body) throw new Error('dev-notes: mount() needs a page with a <body> (call it in the browser, after the page has loaded).');
    const endpoint = typeof config.endpoint === 'string' && config.endpoint ? config.endpoint : '/__devnotes/note';
    const pageCommit = typeof config.commit === 'string' && config.commit ? config.commit.slice(0, 64) : null;
    const sendHeaders = { ...extraHeaders(config.headers), 'X-Dev-Notes': '1' };
    const rules = { secretPaths: config.secretPaths || [], secretQueryPaths: config.secretQueryPaths || [] };
    const E = noteErrors({ maxNotes: config.maxNotes, perHour: config.perHour });
    const keys = installKeys(g);
    keys.inert = false;
    // A capture or a send left running by an earlier widget that was unmounted part-way must not leave the keys open.
    keys.mode = 'idle';
    // False once this widget is unmounted: a picture or a send still running then finishes without touching the
    // shared key listener or the page (StrictMode, Fast Refresh and a new `commit` all unmount in the middle).
    let mounted = true;
    const previousShortcut = keys.isShortcut;
    keys.isShortcut = shortcutTest(config.shortcut, previousShortcut);
    if (config.shortcut === false || config.shortcut === null) keys.pending = false;
    const attached = new Set();
    const altN = config.shortcut === undefined || config.shortcut === true;

    // ---- console errors, sent with the note (the last 20; errors before the widget loaded are not seen) ----
    let errors = [];
    const originalError = console.error;
    const patchedError = function devNotesConsoleError(...args) {
        try { errors = pushError(errors, errorLine(args)); } catch { /* never in the way */ }
        return originalError.apply(this, args);
    };
    console.error = patchedError;
    const onWindowError = (e) => { errors = pushError(errors, errorLine([e.error ?? e.message])); };
    const onRejection = (e) => { errors = pushError(errors, errorLine(['Unhandled rejection:', e.reason])); };
    window.addEventListener('error', onWindowError);
    window.addEventListener('unhandledrejection', onRejection);

    // ---- the page's parts ----
    const removeStyle = addStyle(config.nonce, { '--dn-accent': colourValue(config.accent), '--dn-on-accent': colourValue(config.accentText) });
    const corner = cornerOf(config.corner);
    const toastAt = toastPlace(config.toast);

    const dock = el('div', { className: corner === 'bottom-left' ? 'dn-dock' : `dn-dock dn-at-${corner}`, 'data-dev-notes': true });
    const noteButton = el('button', {
        type: 'button', className: 'dn-btn', 'aria-keyshortcuts': altN ? 'Alt+N' : null, title: `Write a dev note about this screen${altN ? ' (Alt+N)' : ''}`, text: 'Note',
    });
    const sentLine = el('p', { className: toastAt === 'top' ? 'dn-sent dn-toast' : 'dn-sent', 'data-dev-notes': true, text: 'Note kept.' });
    // What a screen reader hears. A live region added to the page with its words already in it is often not
    // announced (VoiceOver, NVDA), so this one is in the page, empty, from mount, and only its text changes (#8).
    // The visible "Note kept." above is the picture of it, and carries no role, so it is not read twice.
    const said = el('div', { className: 'dn-said', role: 'status', 'aria-live': 'polite', 'data-dev-notes': true });
    document.body.append(said);
    if (config.button !== false) dock.append(noteButton);
    for (const t of STOPPED_EVENTS) dock.addEventListener(t, (e) => e.stopPropagation());
    document.body.append(dock);

    const where = el('span', { className: 'dn-where' });
    const picture = el('div');
    const area = el('textarea', { id: 'dn-text', className: 'dn-text', rows: 3, maxlength: MAX_NOTE_CHARS, placeholder: placeholderText(config.placeholder) || null });
    const hint = el('p', { className: 'dn-hint' });
    const errorLineEl = el('p', { className: 'dn-error', role: 'alert' });
    const withoutButton = el('button', { type: 'button', className: 'dn-btn', text: 'Send without the picture' });
    const cancelButton = el('button', { type: 'button', className: 'dn-btn dn-btn-ghost', text: 'Cancel' });
    const sendButton = el('button', { type: 'button', className: 'dn-btn dn-btn-primary', text: 'Send' });
    const box = el('dialog', { className: 'dn-box', 'aria-labelledby': 'dn-title', 'data-dev-notes': true },
        el('div', { className: 'dn-head' }, el('h2', { id: 'dn-title', className: 'dn-title', text: 'Dev note' }), where),
        picture,
        el('label', { className: 'dn-label', for: 'dn-text', text: 'What is wrong here?' }),
        area,
        hint,
        errorLineEl,
        el('div', { className: 'dn-acts' }, withoutButton, cancelButton, sendButton));
    for (const t of STOPPED_EVENTS) box.addEventListener(t, (e) => e.stopPropagation());
    document.body.append(box);

    // ---- what is open ----
    // phase: idle -> capturing -> open -> sending -> (idle | open with an error)
    let phase = 'idle';
    let shot = null; // { blob, url }
    let shotError = null;
    let capture = null;
    let dropShot = false;
    let shotRefused = false;
    let panel = null;
    let returnFocus = null;
    let sentTimer = null;

    const setMode = () => {
        if (!mounted) return;
        keys.mode = phase === 'idle' ? 'idle' : phase === 'capturing' ? 'capturing' : 'open';
    };
    const tooLarge = () => !!shot && !dropShot && (shotRefused || shot.blob.size > MAX_SHOT_BYTES);
    const showError = (msg) => { errorLineEl.textContent = msg || ''; errorLineEl.hidden = !msg; };
    const callAll = (name) => {
        for (const a of attached) { try { a[name]?.(); } catch (e) { errors = pushError(errors, errorLine([`dev-notes ${name}:`, e])); } }
    };

    function render() {
        noteButton.disabled = phase !== 'idle';
        noteButton.textContent = phase === 'capturing' ? 'Taking the picture…' : 'Note';
        const busy = phase === 'sending';
        area.disabled = busy;
        cancelButton.disabled = busy;
        sendButton.disabled = busy || tooLarge();
        sendButton.textContent = busy ? 'Sending…' : 'Send';
        withoutButton.hidden = !tooLarge();
        withoutButton.disabled = busy;
    }

    function showPicture() {
        picture.replaceChildren();
        if (shot && dropShot) picture.append(el('p', { className: 'dn-noshot', text: 'The picture is left out of this note.' }));
        else if (shot) picture.append(el('img', { className: 'dn-thumb', src: shot.url, alt: 'The window as it was when the note was started' }));
        else picture.append(el('p', { className: 'dn-noshot', text: `No picture this time${shotError ? ` (${shotError})` : ''}. The note is still kept.` }));
        if (shot && shotError) picture.append(el('p', { className: 'dn-noshot', text: shotError }));
    }

    function clearShot() {
        if (shot?.url) URL.revokeObjectURL(shot.url);
        shot = null;
    }

    async function start() {
        if (phase !== 'idle') return;
        clearTimeout(sentTimer);
        sentLine.remove();
        said.textContent = '';
        if (config.button !== false && !noteButton.isConnected) dock.append(noteButton);
        returnFocus = document.activeElement;
        phase = 'capturing';
        setMode();
        render();
        showError(null);
        dropShot = false;
        shotRefused = false;
        shotError = null;
        capture = null;
        clearShot();
        where.textContent = pageContext({ loc: window.location }, rules).path;
        try { panel = openPanel(); } catch { panel = null; }
        // The picture first, before the pointer lock is let go or onOpen runs, so it shows the game as it was.
        let r = null;
        try {
            r = await takePicture({ attached: [...attached], glCanvases: keys.glCanvases });
        } catch (e) {
            r = { blob: null, error: String(e?.message || e || 'unknown').slice(0, 200), capture: { dom: false, webgl: 0, method: 'none' } };
        }
        // Unmounted while the picture was drawn: drop it (no object URL is made) and leave everything alone.
        if (!mounted) return;
        if (r.blob) shot = { blob: r.blob, url: URL.createObjectURL(r.blob) };
        shotError = r.error;
        capture = r.capture;
        try { document.exitPointerLock?.(); } catch { /* not locked */ }
        callAll('onOpen');
        phase = 'open';
        setMode();
        showPicture();
        hint.textContent = `Enter sends, Shift+Enter starts a new line, Esc closes. Kept here only, with the address, window size and ${errors.length === 1 ? '1 console error' : `${errors.length} console errors`}.`;
        if (shot && shot.blob.size > MAX_SHOT_BYTES) showError(E.shotTooLarge);
        render();
        try { box.showModal(); } catch { box.setAttribute('open', ''); }
        area.focus();
    }

    function giveFocusBack() {
        if (box.open) box.close();
        const back = returnFocus;
        returnFocus = null;
        if (back && typeof back.focus === 'function' && document.contains(back)) back.focus();
    }

    function close() {
        if (phase === 'sending' || phase === 'idle' || phase === 'capturing') return;
        phase = 'idle';
        setMode();
        showError(null);
        clearShot();
        giveFocusBack();
        render();
        callAll('onClose');
    }

    function gameExtra() {
        const merged = {};
        let any = false;
        for (const a of attached) {
            if (typeof a.extra !== 'function') continue;
            try {
                const v = a.extra();
                if (v && typeof v === 'object' && !Array.isArray(v)) { Object.assign(merged, v); any = true; }
            } catch (e) { errors = pushError(errors, errorLine(['dev-notes extra:', e])); }
        }
        return any ? cleanExtra(merged, rules) : null;
    }

    async function send(withoutShot = false) {
        if (phase !== 'open') return;
        const note = area.value.trim();
        if (!note) { showError(E.empty); area.focus(); return; }
        if (note.length > MAX_NOTE_CHARS) { showError(E.noteTooLong); return; }
        if (withoutShot) dropShot = true;
        const leaveOut = dropShot;
        if (shot && !leaveOut && shot.blob.size > MAX_SHOT_BYTES) { showError(E.shotTooLarge); return; }
        const context = pageContext({
            loc: window.location,
            title: document.title,
            panel,
            width: window.innerWidth,
            height: window.innerHeight,
            dpr: window.devicePixelRatio || 1,
            theme: document.documentElement.dataset.theme || null,
            pageCommit,
            errors,
            screenshotError: shotError || (shot && leaveOut ? 'left out by the writer' : null),
            capture,
        }, rules);
        const form = new FormData();
        form.append('note', note);
        form.append('context', JSON.stringify(context));
        const extra = gameExtra();
        if (extra) form.append('extra', JSON.stringify(extra));
        if (shot && !leaveOut) form.append('screenshot', shot.blob, 'note.png');
        phase = 'sending';
        setMode();
        showError(null);
        showPicture();
        render();
        let failure = null;
        try {
            // A redirect is never followed: an app that sends a signed-out session to its login page would otherwise
            // have the note (a 307 or 308 sends the body again) posted to wherever that is.
            const res = await fetch(endpoint, { method: 'POST', body: form, headers: sendHeaders, credentials: 'same-origin', cache: 'no-store', redirect: 'manual' });
            if (res.type === 'opaqueredirect') failure = SIGNED_OUT;
            else {
                const body = await res.json().catch(() => null);
                if (!res.ok || !body?.ok) failure = body?.error || `The note was not kept (the server answered ${res.status}).`;
                if (res.status === 413 && shot && !leaveOut) shotRefused = true;
            }
        } catch {
            failure = 'Could not reach the server. The note is still here: send it again.';
        }
        // Unmounted while the note was on its way: unmount() already put the picture and the keys away.
        if (!mounted) return;
        if (failure) {
            phase = 'open';
            setMode();
            showError(failure);
            render();
            area.focus();
            return;
        }
        area.value = '';
        clearShot();
        shotError = null;
        phase = 'idle';
        setMode();
        giveFocusBack();
        render();
        callAll('onClose');
        if (toastAt === 'top') document.body.append(sentLine);
        else { noteButton.remove(); dock.append(sentLine); }
        said.textContent = 'Note kept.';
        sentTimer = setTimeout(() => {
            sentLine.remove();
            said.textContent = '';
            if (config.button !== false && !noteButton.isConnected) dock.append(noteButton);
        }, 4000);
    }

    // ---- the keyboard, through keys.js (already listening, ahead of the game) ----
    keys.onShortcut = () => { start(); };
    keys.onKey = (e) => {
        if (phase === 'capturing' || phase === 'sending') { e.preventDefault(); return; }
        if (e.key === 'Escape') { e.preventDefault(); close(); return; }
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target === area) { e.preventDefault(); send(); return; }
        if (e.key === 'Tab') {
            const items = [...box.querySelectorAll('textarea, button:not([disabled]):not([hidden])')];
            if (!items.length) return;
            const first = items[0];
            const last = items[items.length - 1];
            const inside = box.contains(document.activeElement);
            if (!inside || (e.shiftKey && document.activeElement === first)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
    };

    // ---- the box's own controls ----
    noteButton.addEventListener('click', () => start());
    sendButton.addEventListener('click', () => send());
    withoutButton.addEventListener('click', () => send(true));
    cancelButton.addEventListener('click', () => close());
    area.addEventListener('input', () => { if (errorLineEl.textContent === E.empty) showError(null); });
    // Escape is taken by the key listener first; this covers a close the browser asks for some other way.
    box.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    // A click on the backdrop lands on the dialog itself, outside its box.
    box.addEventListener('click', (e) => {
        if (e.target !== box) return;
        const r = box.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
    });
    showError(null);
    render();

    // ---- attach() ----
    // Every registration is a queue entry `{ options, detached, detach }`, the shape the attach shim queues: the
    // detach function handed back points at the entry, and the entry at whichever widget holds it now. unmount()
    // puts the entries still attached back in the queue, so the next mount() (React StrictMode, a hot reload) takes
    // them over and an earlier detach() still works.
    const entries = new Map(); // what callAll and takePicture read -> its queue entry
    function register(q) {
        const rec = { ...q.options };
        attached.add(rec);
        entries.set(rec, q);
        return function unregister() { attached.delete(rec); entries.delete(rec); };
    }
    function attach(options = {}) {
        const q = { options, detached: false, detach: null };
        q.detach = register(q);
        return function detach() {
            q.detached = true;
            if (typeof q.detach === 'function') q.detach();
        };
    }
    const queued = Array.isArray(g[QUEUE]) ? g[QUEUE] : [];
    for (const q of queued) if (q && !q.detached) q.detach = register(q);
    g[QUEUE] = [];

    function unmount() {
        mounted = false;
        clearTimeout(sentTimer);
        clearShot();
        if (box.open) box.close();
        box.remove();
        dock.remove();
        sentLine.remove();
        said.remove();
        removeStyle();
        if (console.error === patchedError) console.error = originalError;
        window.removeEventListener('error', onWindowError);
        window.removeEventListener('unhandledrejection', onRejection);
        keys.onShortcut = null;
        keys.onKey = null;
        keys.isShortcut = previousShortcut;
        keys.mode = 'idle';
        keys.pending = false;
        keys.inert = true;
        const keep = Array.isArray(g[QUEUE]) ? g[QUEUE] : [];
        for (const [rec, q] of entries) {
            attached.delete(rec);
            if (!q.detached) { q.detach = null; keep.push(q); }
        }
        entries.clear();
        g[QUEUE] = keep;
        delete g.__devNotes;
        delete g[SENTINEL];
    }

    const api = { unmount, attach, open: start, close };
    g.__devNotes = { attach, open: start, close };
    g[SENTINEL] = { version: config.version || null, api };
    if (keys.pending) { keys.pending = false; start(); }
    return api;
}

// The plugin's keys.js sets the config before this module runs; with it, the widget starts itself.
if (typeof window !== 'undefined' && globalThis[CONFIG] && !globalThis[SENTINEL]) {
    const go = () => mount(globalThis[CONFIG]);
    if (document.body) go(); else document.addEventListener('DOMContentLoaded', go, { once: true });
}
