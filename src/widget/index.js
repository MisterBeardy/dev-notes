// The note widget, in the page, without a framework. The Vite plugin serves it (built into dist/widget.js) at
// /__devnotes/widget.js, as the first module in <head>, and only under `vite` in development: never in a build.
//
// Alt+N (or the small Note button, bottom left) takes a picture of the window FIRST, then opens a box to write one
// line about it. Enter sends, Shift+Enter is a new line, Esc closes. Send keeps the note, the picture and the page's
// context in the project's notes folder (POST /__devnotes/note).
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
 * Start the widget. `config` comes from the plugin: `endpoint` (where notes are sent, with Vite's base), `button`
 * (show the corner button), `secretPaths`, `secretQueryPaths`, `maxNotes`, `perHour`. Returns `{ unmount, attach }`.
 */
export function mount(config = {}) {
    const g = globalThis;
    if (g[SENTINEL]) return g[SENTINEL].api;
    const endpoint = typeof config.endpoint === 'string' ? config.endpoint : '/__devnotes/note';
    const rules = { secretPaths: config.secretPaths || [], secretQueryPaths: config.secretQueryPaths || [] };
    const E = noteErrors({ maxNotes: config.maxNotes, perHour: config.perHour });
    const keys = installKeys(g);
    const attached = new Set();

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
    const style = el('style', { 'data-dev-notes': true });
    style.textContent = STYLE;
    document.head.append(style);

    const dock = el('div', { className: 'dn-dock', 'data-dev-notes': true });
    const noteButton = el('button', {
        type: 'button', className: 'dn-btn', 'aria-keyshortcuts': 'Alt+N', title: 'Write a dev note about this screen (Alt+N)', text: 'Note',
    });
    const sentLine = el('p', { className: 'dn-sent', role: 'status', text: 'Note kept.' });
    if (config.button !== false) dock.append(noteButton);
    for (const t of STOPPED_EVENTS) dock.addEventListener(t, (e) => e.stopPropagation());
    document.body.append(dock);

    const where = el('span', { className: 'dn-where' });
    const picture = el('div');
    const area = el('textarea', { id: 'dn-text', className: 'dn-text', rows: 3, maxlength: MAX_NOTE_CHARS, placeholder: 'The cube clips through the wall here' });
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

    const setMode = () => { keys.mode = phase === 'idle' ? 'idle' : phase === 'capturing' ? 'capturing' : 'open'; };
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
        try {
            const r = await takePicture({ attached: [...attached], glCanvases: keys.glCanvases });
            if (r.blob) shot = { blob: r.blob, url: URL.createObjectURL(r.blob) };
            shotError = r.error;
            capture = r.capture;
        } catch (e) {
            shotError = String(e?.message || e || 'unknown').slice(0, 200);
            capture = { dom: false, webgl: 0, method: 'none' };
        }
        try { document.exitPointerLock?.(); } catch { /* not locked */ }
        callAll('onOpen');
        phase = 'open';
        setMode();
        showPicture();
        hint.textContent = `Enter sends, Shift+Enter starts a new line, Esc closes. Kept in this project only, with the address, window size and ${errors.length === 1 ? '1 console error' : `${errors.length} console errors`}.`;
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
            const res = await fetch(endpoint, { method: 'POST', body: form, headers: { 'X-Dev-Notes': '1' }, credentials: 'same-origin', cache: 'no-store' });
            const body = await res.json().catch(() => null);
            if (!res.ok || !body?.ok) failure = body?.error || `The note was not kept (the dev server answered ${res.status}).`;
            if (res.status === 413 && shot && !leaveOut) shotRefused = true;
        } catch {
            failure = 'Could not reach the dev server. The note is still here: send it again.';
        }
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
        noteButton.remove();
        dock.append(sentLine);
        sentTimer = setTimeout(() => {
            sentLine.remove();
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
    function attach(options = {}) {
        const entry = { ...options };
        attached.add(entry);
        return function detach() { attached.delete(entry); };
    }
    const queued = Array.isArray(g[QUEUE]) ? g[QUEUE] : [];
    for (const q of queued) if (q && !q.detached) q.detach = attach(q.options);
    g[QUEUE] = [];

    function unmount() {
        clearTimeout(sentTimer);
        clearShot();
        if (box.open) box.close();
        box.remove();
        dock.remove();
        style.remove();
        if (console.error === patchedError) console.error = originalError;
        window.removeEventListener('error', onWindowError);
        window.removeEventListener('unhandledrejection', onRejection);
        keys.onShortcut = null;
        keys.onKey = null;
        keys.mode = 'idle';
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
