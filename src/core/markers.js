// The strings that mean the dev-notes widget, or the attach shim's queue, made it into a build. The Vite plugin's
// build guard fails a build that carries any of them, and `dev-notes check-build <dir>` looks for the same ones.
//
// The widget sets `__devnotes_widget__` on globalThis when it runs and the key listener keeps its state on
// `__devnotes_keys__`; the attach shim queues on `__devNotesQueue`; every route the widget talks to starts with
// `/__devnotes/`. The no-op module a build gets in place of the shim contains none of them, so a clean build has none.

export const BUILD_MARKERS = Object.freeze(['__devnotes_widget__', '__devnotes_keys__', '__devNotesQueue', '/__devnotes/']);

// A script can also ride inside a build as a `data:` URL: Vite inlines a small `import url from './w.js?url'` as
// `data:text/javascript;base64,…`, and other plugins or hand-written code can do the same. The text of every such URL
// (base64 or percent-encoded, JavaScript or HTML) is decoded and searched too, a few levels deep.
const DATA_URL = /data:(?:application|text)\/(?:javascript|ecmascript|x-javascript|html)((?:;[\w.+-]+(?:=[\w.+"-]*)?)*),([A-Za-z0-9+/=_%.!~*'()-]*)/gi;
const MAX_DEPTH = 3;

/** The text inside each script or HTML `data:` URL in a text (undecodable ones are skipped). */
export function dataUrlTexts(text) {
    const out = [];
    for (const m of String(text ?? '').matchAll(DATA_URL)) {
        const params = m[1].toLowerCase();
        try {
            out.push(/;base64(?:;|$)/.test(params)
                ? Buffer.from(decodeURIComponent(m[2]), 'base64').toString('utf8')
                : decodeURIComponent(m[2]));
        } catch { /* not a URL we can read: the plain search still ran over it */ }
    }
    return out;
}

/** Which markers a text holds, in BUILD_MARKERS order (none: []), counting the script `data:` URLs inside it. */
export function findMarkers(text, depth = 0) {
    const s = String(text ?? '');
    const found = new Set(BUILD_MARKERS.filter((m) => s.includes(m)));
    if (depth < MAX_DEPTH && found.size < BUILD_MARKERS.length) {
        for (const inner of dataUrlTexts(s)) for (const m of findMarkers(inner, depth + 1)) found.add(m);
    }
    return BUILD_MARKERS.filter((m) => found.has(m));
}

/** Is a file of this name one the guard reads? JavaScript, HTML and source maps, and CSS and SVG (for the `data:` URLs in them). */
export const isScannedFile = (name) => /\.(?:m?js|cjs|html?|map|css|svg)$/i.test(String(name));
