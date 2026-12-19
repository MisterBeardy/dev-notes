// The picture: what is in the window now, the 3D scene included.
//
// A WebGL canvas is blank to anything that reads it later unless the game made it with preserveDrawingBuffer, which
// costs every frame. So, for each attached renderer, in ONE synchronous block: draw a fresh frame and copy it onto a
// plain 2D canvas straight away (same task, no await, so the buffer is still there). Each 2D copy then stands in for
// its WebGL canvas in the live page (its id and attributes, style and size; the WebGL canvas pinned out of sight at the
// same size, see swapIn), the page is drawn with modern-screenshot, and everything is put back. The HUD over the scene comes out over it, because it is the page's
// own layout that draws it.
//
// Fallbacks: no renderer attached, the page alone (a WebGL canvas comes out blank, and the note says so); the page
// cannot be drawn, the 3D copies alone at their places; neither, no picture (the note is still kept).
//
// Known limits (README): only the window's own area at its scroll position; a canvas's CSS transforms and filters
// are drawn from its copy as the page lays it out; an extra frame is drawn (renderer.info counts it, onBeforeRender
// runs, a game that steps physics in render steps once); a canvas with a picture from another site cannot be read
// (the page's picture fails and so does the 3D one); no WebGPU, WebXR or video.

import { domToBlob } from 'modern-screenshot';
import { MAX_SHOT_BYTES } from '../core/rules.js';

// What a picture from another site is drawn as: a 1x1 transparent PNG, so the page is never asked to fetch it.
const BLANK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
export const NOT_ATTACHED = 'WebGL canvas not attached: drawn blank';
const TIMEOUT_MS = 15_000;

const ownSite = (url) => {
    try { return new URL(url, location.href).origin === location.origin; } catch { return false; }
};
const isOurs = (n) => n?.nodeType === 1 && n.hasAttribute?.('data-dev-notes');

/** One fresh frame of each attached renderer, copied at once onto a 2D canvas. Synchronous on purpose. */
export function snapshotRenderers(attached) {
    const shots = [];
    for (const a of attached) {
        const canvas = a.renderer?.domElement;
        if (!canvas || !canvas.isConnected) continue;
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        try {
            if (typeof a.render === 'function') a.render();
            else a.renderer.render(a.scene, a.camera);
            const copy = document.createElement('canvas');
            copy.width = canvas.width;
            copy.height = canvas.height;
            copy.getContext('2d').drawImage(canvas, 0, 0);
            shots.push({ canvas, copy, rect });
        } catch { /* this one is left out; the others still count */ }
    }
    return shots;
}

// Attributes the copy does not take from its canvas: its own pixel size, the inline style (set below) and inline
// event handlers (the copy is a picture, not a second game canvas). `id` is MOVED, not copied, so it stays unique and
// the page's `#game {…}` rules lay the copy out as they laid out the canvas.
const NOT_COPIED = new Set(['id', 'style', 'width', 'height']);
const copiedAttribute = (name) => !NOT_COPIED.has(name) && !/^on/i.test(name);

/** What the hidden canvas is pinned to while its copy stands in: the same content and padding box, out of the flow. */
function pinnedStyle(cs) {
    const px = (v) => parseFloat(v) || 0;
    const w = Math.max(0, px(cs.width) - (cs.boxSizing === 'border-box' ? px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth) : 0));
    const h = Math.max(0, px(cs.height) - (cs.boxSizing === 'border-box' ? px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth) : 0));
    return [
        'position:fixed', 'left:0', 'top:0', 'right:auto', 'bottom:auto', 'margin:0', 'transform:none',
        'box-sizing:content-box', `width:${w}px`, `height:${h}px`, 'min-width:0', 'min-height:0', 'max-width:none', 'max-height:none',
        `padding:${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`, 'border:0',
        'visibility:hidden', 'pointer-events:none',
        // No transition or animation of its own: a `transition: width 0.3s` on the canvas would otherwise animate it
        // into the pinned size (and its observed size would change after all), and an animation could move it.
        'transition:none', 'animation:none',
    ].map((d) => `${d} !important`).join(';');
}

/**
 * Put each copy in its canvas's place in the page; returns a function that puts everything back. If anything throws
 * part-way, what was already done is put back before the error goes on.
 *
 * The copy goes in just before its canvas with the canvas's attributes (its `id` moved over, everything else but the
 * pixel size, style and inline handlers copied) and inline style, so the page's own CSS lays it out where the canvas
 * was. The canvas itself is not taken out of layout (display:none would make it 0×0, and a game's ResizeObserver or
 * resize-to-display loop would call renderer.setSize(0, 0) while the picture is drawn). Nor is it left in the flow
 * with visibility:hidden, which would push everything after it down by its own height. It is pinned instead: fixed at
 * the top left (of the window, or of a transformed ancestor), out of the flow (so it pushes nothing, and a fixed box
 * adds no scrolling), invisible, with the same content size and padding it had, so its clientWidth, clientHeight and
 * observed size do not change. All the measuring is done before anything moves. While the picture is drawn the game
 * keeps running, and a lookup of the canvas by its id in that time finds the copy.
 */
export function swapIn(shots, getStyle = (el) => globalThis.getComputedStyle(el)) {
    const undo = [];
    const restore = () => { while (undo.length) { try { undo.pop()(); } catch { /* best effort */ } } };
    try {
        const plans = shots.map(({ canvas, copy }) => {
            const cs = getStyle(canvas);
            return { canvas, copy, width: cs.width, height: cs.height, pinned: pinnedStyle(cs) };
        });
        for (const { canvas, copy, width, height, pinned } of plans) {
            for (const name of canvas.getAttributeNames()) if (copiedAttribute(name)) copy.setAttribute(name, canvas.getAttribute(name));
            copy.style.cssText = canvas.style.cssText;
            if (!canvas.style.width) copy.style.width = width;
            if (!canvas.style.height) copy.style.height = height;
            // A new element with the canvas's class would start the class's animation from its first frame (a fade-in
            // from opacity 0 would draw it invisible): the copy is drawn at rest.
            copy.style.setProperty('animation', 'none', 'important');
            copy.style.setProperty('transition', 'none', 'important');
            canvas.before(copy);
            undo.push(() => copy.remove());
            const id = canvas.getAttribute('id');
            if (id !== null) {
                canvas.removeAttribute('id');
                undo.push(() => canvas.setAttribute('id', id));
                copy.setAttribute('id', id);
                undo.push(() => copy.removeAttribute('id'));
            }
            // Through the CSSOM (style.cssText), never setAttribute('style'): a page whose Content-Security-Policy has
            // no 'unsafe-inline' in style-src refuses a style attribute set from script, but not the CSSOM. Put back
            // the same way, the attribute comes back as the browser writes it (`width: 10px;` for `width:10px`):
            // the same declarations, not always the same characters. No attribute at all comes back as none.
            const style = canvas.getAttribute('style');
            canvas.style.cssText = pinned;
            undo.push(() => { if (style === null) canvas.removeAttribute('style'); else canvas.style.cssText = style; });
        }
    } catch (e) {
        restore();
        throw e;
    }
    return restore;
}

function withTimeout(promise, ms, what) {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} took too long`)), ms); });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function drawPage(scale) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const x = window.scrollX;
    const y = window.scrollY;
    return domToBlob(document.documentElement, {
        width: w,
        height: h,
        scale,
        type: 'image/png',
        backgroundColor: getComputedStyle(document.body).backgroundColor || null,
        // Shift the copy so the part of the page in the window is what lands in the picture.
        style: x || y ? { marginTop: `${-y}px`, marginLeft: `${-x}px` } : null,
        filter: (n) => !isOurs(n),
        timeout: 8000,
        // The page's own files are fetched as usual; anything from another site is never fetched.
        fetchFn: async (url) => (url.startsWith('data:') || url.startsWith('blob:') || ownSite(url) ? false : BLANK),
        fetch: { placeholderImage: BLANK },
    });
}

/** The 3D copies alone, at their places in the window, over the page's background colour. */
function drawCopies(shots, scale) {
    const out = document.createElement('canvas');
    out.width = Math.round(window.innerWidth * scale);
    out.height = Math.round(window.innerHeight * scale);
    const ctx = out.getContext('2d');
    ctx.fillStyle = getComputedStyle(document.body).backgroundColor || '#000';
    ctx.fillRect(0, 0, out.width, out.height);
    for (const { copy, rect } of shots) ctx.drawImage(copy, rect.left * scale, rect.top * scale, rect.width * scale, rect.height * scale);
    return new Promise((ok, fail) => {
        try { out.toBlob((b) => (b ? ok(b) : fail(new Error('the browser made no picture'))), 'image/png'); } catch (e) { fail(e); }
    });
}

/** WebGL canvases on screen that no attach() covers. */
function unattachedGl(attached, glCanvases) {
    if (!glCanvases) return 0;
    const covered = new Set(attached.map((a) => a.renderer?.domElement).filter(Boolean));
    return [...document.querySelectorAll('canvas')]
        .filter((c) => glCanvases.has(c) && !covered.has(c) && !isOurs(c) && c.getClientRects().length > 0).length;
}

/**
 * Take the picture. Resolves `{ blob, error, capture }`: `blob` a PNG (or null), `error` a short reason for anything
 * missing from it (or null), `capture` `{ dom, webgl, method }` for the note.
 */
export async function takePicture({ attached = [], glCanvases = null } = {}) {
    const notes = [];
    if (unattachedGl(attached, glCanvases)) notes.push(NOT_ATTACHED);
    const dpr = window.devicePixelRatio || 1;
    const big = Math.min(dpr, 2);

    // Both of these happen before anything awaits: the frame and its copy in one task.
    const shots = snapshotRenderers(attached);
    let restore = () => {};
    let blob = null;
    let domError = null;
    try {
        restore = swapIn(shots);
        blob = await withTimeout(drawPage(big), TIMEOUT_MS, 'the picture');
        // A big window at 2x can pass the limit where the same picture at 1x does not.
        if (blob && blob.size > MAX_SHOT_BYTES && big > 1) blob = await withTimeout(drawPage(1), TIMEOUT_MS, 'the picture');
        if (!blob) throw new Error('the browser made no picture');
    } catch (e) {
        blob = null;
        domError = String(e?.message || e || 'the page could not be drawn').slice(0, 120);
    } finally {
        restore();
    }
    if (blob) return { blob, error: notes.join('; ') || null, capture: { dom: true, webgl: shots.length, method: shots.length ? 'swap' : 'dom' } };

    if (shots.length) {
        try {
            let copies = await drawCopies(shots, big);
            if (copies.size > MAX_SHOT_BYTES && big > 1) copies = await drawCopies(shots, 1);
            notes.push(`the page could not be drawn (${domError}): the 3D scene alone`);
            return { blob: copies, error: notes.join('; ').slice(0, 300), capture: { dom: false, webgl: shots.length, method: 'webgl-only' } };
        } catch (e) {
            notes.push(`the 3D scene could not be drawn either (${String(e?.message || e).slice(0, 80)})`);
        }
    }
    notes.unshift(domError || 'no picture');
    return { blob: null, error: notes.join('; ').slice(0, 300), capture: { dom: false, webgl: 0, method: 'none' } };
}
