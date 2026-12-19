// The keyboard, from before the game's own code runs. The Vite plugin serves this, built as a classic synchronous
// script, at /__devnotes/keys.js and puts it first in <head>, so its listeners on window's CAPTURE phase are added
// before any of the game's: they see every key first. A page that mounts the widget itself (`./widget`'s mount())
// without this script gets the same listeners when mount() runs, so only the game's listeners added after that come
// second (README, "Any page").
//
// - Closed: Alt+N (by the key's position, so a Mac's "˜" counts) opens the note box. That keydown is stopped and
//   its default prevented; the widget has not loaded yet if it is pressed very early, so it is remembered (`pending`)
//   and the box opens when the widget mounts. `state.isShortcut` is what decides (Alt+N by default; mount() can set
//   another test, or one that is never true).
// - Open (or while the picture is being taken): every keydown and keypress is stopped before the game sees it, and
//   keydown is handed to the widget (Esc, Enter, Tab). What the browser does with a key (typing in the box) still
//   happens. keyup ALWAYS passes, so a key the game saw go down (W held for walking) is also seen coming up.
//
// It also notes which canvases were given a WebGL context (by wrapping getContext), so a picture can say when a 3D
// canvas was not attached and came out blank. Nothing else is touched.

import { isNoteShortcut } from '../core/rules.js';

export const KEYS_STATE = '__devnotes_keys__';

/** Install once per window; returns the shared state. `g` is the window (a stand-in in the tests). */
export function installKeys(g = globalThis) {
    if (g[KEYS_STATE]) return g[KEYS_STATE];
    const state = {
        // 'idle' | 'capturing' | 'open'
        mode: 'idle',
        pending: false,
        // True after the widget was unmounted: the listeners stay (they cannot be put back first in line later) but
        // take nothing, so Alt+N reaches the page again and nothing is remembered for a later mount.
        inert: false,
        onShortcut: null,
        onKey: null,
        isShortcut: isNoteShortcut,
        glCanvases: typeof WeakSet === 'function' ? new WeakSet() : null,
    };
    const onKeyDown = (e) => {
        if (state.inert) return;
        if (state.mode === 'idle') {
            let hit = false;
            try { hit = typeof state.isShortcut === 'function' && !!state.isShortcut(e); } catch { hit = false; }
            if (!hit) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            if (e.repeat) return;
            if (typeof state.onShortcut === 'function') state.onShortcut();
            else state.pending = true;
            return;
        }
        e.stopImmediatePropagation();
        if (typeof state.onKey === 'function') state.onKey(e);
        else e.preventDefault();
    };
    const onKeyPress = (e) => {
        if (!state.inert && state.mode !== 'idle') e.stopImmediatePropagation();
    };
    // An options object, not `true`: Node's EventTarget (the unit tests' window) does not remove a listener added
    // with a bare `true`. Browsers take either.
    const capture = { capture: true };
    g.addEventListener('keydown', onKeyDown, capture);
    g.addEventListener('keypress', onKeyPress, capture);

    const proto = g.HTMLCanvasElement?.prototype;
    if (proto && typeof proto.getContext === 'function' && !proto.getContext.__devnotes) {
        const original = proto.getContext;
        const wrapped = function getContext(type, ...rest) {
            const ctx = original.call(this, type, ...rest);
            if (ctx && typeof type === 'string' && /webgl/i.test(type)) state.glCanvases?.add(this);
            return ctx;
        };
        Object.defineProperty(wrapped, '__devnotes', { value: true });
        proto.getContext = wrapped;
    }
    state.remove = () => {
        g.removeEventListener('keydown', onKeyDown, capture);
        g.removeEventListener('keypress', onKeyPress, capture);
    };
    g[KEYS_STATE] = state;
    return state;
}
