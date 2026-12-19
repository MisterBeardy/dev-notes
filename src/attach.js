// `@misterbeardy/dev-notes/attach`: tell the note widget about a Three.js renderer, so the picture shows the 3D scene.
//
//   import { attach } from '@misterbeardy/dev-notes/attach';
//   if (import.meta.env.DEV) attach({ renderer, scene, camera });
//
// Options: `renderer`, `scene`, `camera` (the widget draws one fresh frame with renderer.render(scene, camera) and
// copies it straight away, so preserveDrawingBuffer is not needed); `render` (a function that draws one frame
// instead, such as `() => composer.render()` for an EffectComposer); `extra` (a function returning a small object
// about the game, sent with the note, at most 8 KB as JSON: level, seed, fps); `onOpen` and `onClose` (called when the
// note box opens and closes: clear held keys, pause, reset the clock). Returns a function that detaches it again.
//
// This file is tiny on purpose: it hands the options to the widget when the widget is there, and queues them until it
// is. In a production build the Vite plugin swaps it for a module that does nothing (`attach` returns a no-op), so
// none of this ships.

export function attach(options = {}) {
    const g = globalThis;
    if (g.__devNotes && typeof g.__devNotes.attach === 'function') return g.__devNotes.attach(options);
    const queue = (g.__devNotesQueue = Array.isArray(g.__devNotesQueue) ? g.__devNotesQueue : []);
    const entry = { options, detached: false, detach: null };
    queue.push(entry);
    return function detach() {
        entry.detached = true;
        if (typeof entry.detach === 'function') entry.detach();
    };
}

export default attach;
