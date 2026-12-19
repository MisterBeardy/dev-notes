// The key listener (keys.js) and the attach shim, in node with a stand-in window: what reaches the game while the
// note box is closed, while the picture is taken and while it is open. The widget itself, in a real browser, is
// round 3's Playwright suite.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installKeys, KEYS_STATE } from '../../src/widget/keys.js';

class FakeKey extends Event {
    constructor(type, init = {}) {
        super(type, { cancelable: true, bubbles: true });
        Object.assign(this, { key: '', code: '', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, ...init });
    }
}

/** A window: keys.js listens on its capture phase first; the "game" listens after it, on the same target. */
function fakeWindow() {
    const win = new EventTarget();
    const seen = [];
    const keys = installKeys(win);
    for (const t of ['keydown', 'keyup', 'keypress']) win.addEventListener(t, (e) => seen.push(`${t}:${e.code}`), true);
    const press = (type, init) => { const e = new FakeKey(type, init); win.dispatchEvent(e); return e; };
    return { win, keys, seen, press };
}

describe('the key listener', () => {
    let w;
    beforeEach(() => { w = fakeWindow(); });

    test('installed once per window', () => {
        assert.equal(installKeys(w.win), w.keys);
        assert.equal(w.win[KEYS_STATE], w.keys);
    });
    test('closed: the game sees every key; Alt+N is taken, before the widget loads too', () => {
        w.press('keydown', { code: 'KeyW', key: 'w' });
        const alt = w.press('keydown', { code: 'KeyN', key: '˜', altKey: true });
        assert.equal(alt.defaultPrevented, true);
        assert.deepEqual(w.seen, ['keydown:KeyW']);
        assert.equal(w.keys.pending, true);
        let opened = 0;
        w.keys.onShortcut = () => { opened++; };
        w.press('keydown', { code: 'KeyN', altKey: true });
        assert.equal(opened, 1);
        // A held Alt+N repeating does not open it again, and is still not the game's.
        w.press('keydown', { code: 'KeyN', altKey: true, repeat: true });
        assert.equal(opened, 1);
        assert.deepEqual(w.seen, ['keydown:KeyW']);
    });
    test('open or taking the picture: keydown and keypress stop here, keyup always passes', () => {
        for (const mode of ['open', 'capturing']) {
            w.seen.length = 0;
            w.keys.mode = mode;
            const got = [];
            w.keys.onKey = (e) => got.push(e.code);
            w.press('keydown', { code: 'KeyA', key: 'a' });
            w.press('keypress', { code: 'KeyA', key: 'a' });
            w.press('keyup', { code: 'KeyA', key: 'a' });
            assert.deepEqual(w.seen, ['keyup:KeyA'], mode);
            assert.deepEqual(got, ['KeyA'], mode);
        }
    });
    test('held W, Alt+N, release W while open, Esc: the game sees W go down and come up', () => {
        w.press('keydown', { code: 'KeyW', key: 'w' });
        w.keys.onShortcut = () => { w.keys.mode = 'open'; };
        w.keys.onKey = (e) => { if (e.key === 'Escape') w.keys.mode = 'idle'; };
        w.press('keydown', { code: 'KeyN', altKey: true });
        w.press('keyup', { code: 'KeyW', key: 'w' });
        w.press('keydown', { code: 'Escape', key: 'Escape' });
        assert.equal(w.keys.mode, 'idle');
        w.press('keydown', { code: 'KeyD', key: 'd' });
        assert.deepEqual(w.seen, ['keydown:KeyW', 'keyup:KeyW', 'keydown:KeyD']);
    });
    test('open with no widget handler yet: the key is stopped and its default prevented', () => {
        w.keys.mode = 'open';
        const e = w.press('keydown', { code: 'KeyA' });
        assert.equal(e.defaultPrevented, true);
        assert.deepEqual(w.seen, []);
    });
    test('remove() takes the listeners off', () => {
        w.keys.remove();
        w.keys.mode = 'open';
        w.press('keydown', { code: 'KeyA' });
        assert.deepEqual(w.seen, ['keydown:KeyA']);
    });
    test('getContext is wrapped to note WebGL canvases, once', () => {
        class Canvas { getContext(type) { return { type }; } }
        const win = new EventTarget();
        win.HTMLCanvasElement = Canvas;
        const keys = installKeys(win);
        const gl = new Canvas();
        const flat = new Canvas();
        assert.deepEqual(gl.getContext('webgl2'), { type: 'webgl2' });
        flat.getContext('2d');
        assert.equal(keys.glCanvases.has(gl), true);
        assert.equal(keys.glCanvases.has(flat), false);
        const wrapped = Canvas.prototype.getContext;
        delete win[KEYS_STATE];
        installKeys(win);
        assert.equal(Canvas.prototype.getContext, wrapped);
    });
});

describe('the attach shim', () => {
    test('queues until the widget is there, then hands over; detach works either side', async () => {
        const { attach } = await import(`../../src/attach.js?fresh=${Date.now()}`);
        delete globalThis.__devNotes;
        delete globalThis.__devNotesQueue;
        try {
            const d1 = attach({ id: 1 });
            attach({ id: 2 });
            assert.deepEqual(globalThis.__devNotesQueue.map((q) => q.options.id), [1, 2]);
            d1();
            assert.equal(globalThis.__devNotesQueue[0].detached, true);
            const live = [];
            globalThis.__devNotes = { attach: (o) => { live.push(o.id); return () => live.splice(live.indexOf(o.id), 1); } };
            const d3 = attach({ id: 3 });
            assert.deepEqual(live, [3]);
            d3();
            assert.deepEqual(live, []);
        } finally {
            delete globalThis.__devNotes;
            delete globalThis.__devNotesQueue;
        }
    });
});
