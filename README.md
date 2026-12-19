# @misterbeardy/dev-notes

Alt+N dev notes for web games. While you play the game under `vite`, press
**Alt+N** (or the small **Note** button, in the bottom-left corner unless you
choose another): the widget takes a picture of the window, the 3D scene
included, then opens a box for one line about what is wrong. The note, the picture and a little context (the
page's address, the window size, the last console errors, the commit) are kept
as two files in the project's `.devnotes/` folder, which git ignores. Later,
`/notes` in Claude Code works through them one at a time.

It runs only under `vite` in development. A production build never carries it,
and the build fails if anything of it slips in.

A page that is not served by Vite (a Next.js app, say) mounts the same widget
in code and takes notes with a route handler: see
[Any page: Next.js and others](#any-page-nextjs-and-others).

- [Install](#install) · [Vite setup](#vite-setup) · [Three.js](#threejs-the-3d-scene-in-the-picture)
  · [Keyboard and mouse](#the-keyboard-the-mouse-and-pausing)
- [Any page: Next.js and others](#any-page-nextjs-and-others) · [Your own route, built on parts](#your-own-route-built-on-parts)
  · [A strict Content-Security-Policy](#a-strict-content-security-policy)
- [What the picture contains](#what-the-picture-contains) · [Where notes are kept](#where-notes-are-kept)
  · [/notes with Claude Code](#notes-with-claude-code)
- [Keeping it out of production](#keeping-it-out-of-production) · [Security model](#security-model)
  · [Known edges](#known-edges) · [Plain Node](#plain-node) · [Licence](#licence)

## Install

As a development dependency, pinned to a release tag (there is no npm
registry release):

```sh
npm install -D github:MisterBeardy/dev-notes#v0.3.0
```

It needs Node 20 or newer and, for the Vite plugin, Vite 6.4.6+, 7.3.8+ or
8.3.7+ (older Vite releases lack the 2025 and 2026 `server.fs.deny` fixes this
relies on). Without Vite it needs no bundler of its own (the widget and the
route handler are below). It has no runtime dependencies: the browser side is
prebuilt in `dist/`.

To move to a newer release, install its tag the same way, and read the
**Upgrading** notes in `CHANGELOG.md` for every release in between.

## Vite setup

One line in `vite.config.js`:

```js
import { defineConfig } from 'vite';
import devNotes from '@misterbeardy/dev-notes/vite';

export default defineConfig({
    plugins: [devNotes()],
});
```

Then `npx --no -- dev-notes init` once, which:

- writes `.claude/commands/notes.md` (the `/notes` command; never over an
  existing one unless `--force`),
- appends `/.devnotes/` to `.gitignore`,
- writes `dev-notes.config.json` (`{ "pull": null }`) if there is none,
- **prints**, and does not apply, the `vite.config.js` line above and the npm
  scripts you may want:

  ```json
  "notes": "dev-notes list",
  "notes:done": "dev-notes done",
  "check-build": "dev-notes check-build dist"
  ```

Always run the command as `npx --no -- dev-notes …` (inside an npm script,
plain `dev-notes …`): `--no` stops npx from fetching a package of that name
from the registry if this one is not installed.

### Options

`devNotes({ … })` takes:

| Option | Default | What it does |
|---|---|---|
| `dir` | `'.devnotes'` | The notes folder, relative to the project. `DEV_NOTES_DIR` in the environment wins. Give the CLI the same one (`"dir"` in `dev-notes.config.json`, or `DEV_NOTES_DIR`). |
| `modes` | `['development']` | The Vite modes it runs in. It never runs for `vite build`, `vite preview`, or Vitest (mode `test`). |
| `button` | `true` | Show the small Note button. `false` leaves only Alt+N. |
| `corner`, `toast`, `placeholder`, `accent`, `accentText` | | The box's place, wording and colour, as `mount()` takes them ([The box's look](#the-boxs-look)). |
| `gitignore` | `true` | Add the notes folder to `.gitignore` once, when `vite` starts. |
| `maxNotes` | `500` | Notes the folder may hold before new ones are refused (nothing is ever deleted to make room). |
| `perHour` | `60` | Notes per hour, a brake on a stuck key or a runaway script. |
| `secretPaths` | `[]` | Path prefixes whose next segment is a secret (`['/join']` turns `/join/abc123` into `/join/:token`). |
| `secretQueryPaths` | `[]` | Paths whose whole query string is a secret. |
| `ids` | none | `(path) => ({ levelId: … })`: the ids a page is about, kept with the note. |
| `username` | `null` | A name to keep with each note. |
| `git` | `true` | Keep the commit (`commit`) and whether the working tree had changes (`commitDirty`) with each note, read with two `git` calls (no shell, with a timeout). `false` keeps neither. |

A game's address is scrubbed before it is kept whatever these say: query and
hash values whose key names a token, session, key or invite, and long
random-looking values, are taken out. Console errors and the title get the
same treatment.

### A worker that imports `attach`

A worker is built with `worker.plugins`, not `plugins`. If a worker imports
`@misterbeardy/dev-notes/attach`, add the plugin there too, or the worker
build keeps the real `attach` and the build guard fails the build:

```js
export default defineConfig({
    plugins: [devNotes()],
    worker: { plugins: () => [devNotes()] },
});
```

## Three.js: the 3D scene in the picture

A WebGL canvas reads back blank after its frame unless the game created it
with `preserveDrawingBuffer: true`, which costs every frame. Instead, tell the
widget about the renderer, and it draws one fresh frame and copies it at once:

```js
import { attach } from '@misterbeardy/dev-notes/attach';

if (import.meta.env.DEV) attach({ renderer, scene, camera });
```

In a production build the plugin replaces `attach` with a function that does
nothing, so the `import.meta.env.DEV` check is for clarity, not safety. (Note
that `import.meta.env.DEV` is false under `NODE_ENV=production vite`, so a
game started that way never attaches and its scene comes out blank.)

With an **EffectComposer** (or any other way the game draws a frame), pass the
function that draws one:

```js
attach({ renderer, render: () => composer.render() });
```

All the options:

```js
const detach = attach({
    renderer,                 // a THREE.WebGLRenderer; its domElement is the canvas copied
    scene, camera,            // what renderer.render(scene, camera) draws, when there is no `render`
    render: () => composer.render(),            // draws one frame instead
    extra: () => ({ level, seed, fps }),        // a few facts about the game, kept with the note (8 KB at most)
    onOpen: () => { paused = true; input.clear(); },   // the note box opened
    onClose: () => { paused = false; clock.getDelta(); }, // and closed
});
// detach() when the renderer goes away.
```

Several renderers (a minimap, a second view) can each be attached; `extra`
results are merged. A WebGL canvas on the page that no `attach` covers comes
out blank, and the note says so (`screenshotError: "WebGL canvas not attached:
drawn blank"`).

## The keyboard, the mouse, and pausing

The widget's key listener is a small classic script put first in `<head>`, so
it runs before any of the game's code and sees every key first, whatever the
game listens for.

- **Closed:** Alt+N (by key position, so a Mac's `˜` counts) opens the box.
  That keydown never reaches the game (its keyup does, like every keyup).
  Every other key is left alone.
- **Open:** every `keydown` and `keypress` is stopped before the game sees it;
  typing goes into the box. **`keyup` always passes**, so a key the game saw
  go down (W held to walk) is also seen coming up. Enter sends, Shift+Enter is
  a new line, Esc closes, Tab stays inside the box.
- **Mouse:** the box is a modal `<dialog>`, so the page under it is inert, and
  pointer, mouse, wheel, touch and context-menu events in the box do not
  bubble out to the game's listeners on `document` or `window`. A listener the
  game added in the **capture** phase on `window` or `document` still sees
  them: the widget cannot get in front of those without breaking the game's
  own UI.
- **Pointer lock** is released when the box opens (after the picture, so the
  picture shows the game as it was).
- **Gamepads** are not intercepted: a game polling `navigator.getGamepads()`
  keeps reading them. Pause in `onOpen` if that matters.

`onOpen` is the place to clear held input and pause; `onClose` to reset the
game's clock, so the time the box was open does not arrive as one huge frame.

## Any page: Next.js and others

A page that Vite does not serve gets the same widget from
`@misterbeardy/dev-notes/widget` and calls `mount()` itself, and the server
takes the notes with `handleNoteRequest` from `@misterbeardy/dev-notes/node`,
a handler that takes a web `Request` and returns a `Response`. Nothing is
injected into the page and nothing is added to the server on its own: both are
code in the app, behind a development-only check.

### The widget, from a client component

```js
// app/dev-notes.js
'use client';
import { useEffect } from 'react';

export default function DevNotes({ commit }) {
    useEffect(() => {
        let api = null;
        let gone = false;
        if (process.env.NODE_ENV === 'development') {
            import('@misterbeardy/dev-notes/widget').then(({ mount }) => {
                if (!gone) api = mount({ endpoint: '/api/dev-notes', commit });
            });
        }
        return () => { gone = true; api?.unmount(); };
    }, [commit]);
    return null;
}
```

The `import()` is **inside** the `if`. Do not turn it round into an early
`return` with the `import()` after it: some bundlers drop the code inside a
dead branch but not the code after an early return, and the widget ends up in
the production bundle (`next build --webpack` and esbuild both do this; Next's
default Turbopack build happened not to; `check-build` catches it either way).

Render `<DevNotes />` once, in the root layout. Calling `mount()` while a
widget is mounted returns that widget and ignores the new options; `unmount()`
takes every part of it away, and keeps what was attached for the next
`mount()`, so React's StrictMode (mount, unmount, mount) is fine. After
`unmount()` the key listener stays on the page but takes no key, Alt+N
included, until the next `mount()`.

`mount(options)` returns `{ unmount, attach, open, close }` and takes:

| Option | Default | What it does |
|---|---|---|
| `endpoint` | `'/__devnotes/note'` | Where notes are sent. A path on the page's own origin (the endpoint refuses any other origin). A redirect from it is never followed: the box says the writer may be signed out, and keeps the text. |
| `commit` | `null` | The commit the page was built from, kept as the note's `pageCommit`. |
| `button` | `true` | Show the small Note button. |
| `shortcut` | `true` | `true` for Alt+N, `false` for none (the button only), or `(keydownEvent) => boolean` for another key. |
| `headers` | `{}` | More headers for the note request, such as a CSRF token the server's `authorize` checks. `Content-Type`, `Content-Length`, `Origin`, `Cookie`, `Host` and `X-Dev-Notes` are never replaced. |
| `nonce` | none | For the one `<style>` element, only in a browser without constructable stylesheets (below). |
| `secretPaths`, `secretQueryPaths` | `[]` | As the plugin's: what is taken out of the page's address before it is sent. |
| `corner` | `'bottom-left'` | The corner the Note button sits in: `'bottom-left'`, `'bottom-right'`, `'top-left'` or `'top-right'`. Next.js puts its dev-tools badge bottom left by default, so give a Next.js app another corner (or move the badge with `devIndicators.position`). |
| `toast` | `'top'` | Where "Note kept." shows for four seconds after a send: `'top'`, centred at the top of the window, clear of every corner, or `'corner'`, in the button's place (where it was before this option existed). |
| `placeholder` | `"What's wrong here, or what should change?"` | The box's sample text. `''` for none. One line, at most 200 characters. |
| `accent` | the page's `--dev-notes-accent`, else orange | The box's accent colour (the Send button, the focus rings), any CSS colour: `'#2563eb'`, `'oklch(0.6 0.15 250)'`, `'var(--brand)'`. A value that is not a colour, or that contains `;`, braces, angle brackets or a backslash, is ignored. A value with `var()` in it is taken as given. |
| `accentText` | the page's `--dev-notes-on-accent`, else near-black | The text on the accent (the Send button's label). Set it with a dark `accent`. |

#### The box's look

Every colour of the box is a custom property on the widget's own elements
(`--dn-bg`, `--dn-surface`, `--dn-text`, `--dn-accent` and the rest, in
`src/widget/style.js`). The accent can follow the app without an option: set
`--dev-notes-accent` (and `--dev-notes-on-accent`, the text on it) on `:root`
`<body>` or any ancestor, and the widget takes it.

```css
:root { --dev-notes-accent: var(--accent); --dev-notes-on-accent: var(--on-accent); }
```

The `accent` and `accentText` options win over the property. Only the options
are checked; the page property is not. An invalid `--dev-notes-accent` (one
that is not a colour) can leave the Send button with no background colour.
The options are set through the CSSOM, never written into CSS text; the page
property is plain `var()` in the widget's stylesheet. Both work under a strict
`style-src`. With neither, the box keeps the orange it always had.

For the 3D scene, the widget's `attach` works as in
[Three.js](#threejs-the-3d-scene-in-the-picture). Load it the same way, behind
the check, so it can never reach a production bundle; it waits for the widget
if it comes first:

```js
if (process.env.NODE_ENV === 'development') {
    import('@misterbeardy/dev-notes/attach').then(({ attach }) => {
        detach = attach({ renderer, scene, camera });
    });
}
```

### The route handler

`allowUnknownRemote: true` below is safe **only** because the dev server
listens on loopback alone, so `package.json` must say:

```json
"dev": "next dev -H 127.0.0.1"
```

```js
// app/api/dev-notes/route.js
export async function POST(request) {
    if (process.env.NODE_ENV === 'development') {
        const { handleNoteRequest } = await import('@misterbeardy/dev-notes/node');
        return handleNoteRequest(request, { allowUnknownRemote: true });
    }
    return new Response('Not found.', { status: 404 });
}
```

It takes a note exactly as the Vite plugin's endpoint does (the same code: same
origin, `X-Dev-Notes: 1`, multipart under the size cap, a real PNG, 60 an hour,
500 in the folder; see [Security model](#security-model)) and keeps it in
`.devnotes/` in the server's working folder (`dir` or `DEV_NOTES_DIR` to move
it). Run `npx --no -- dev-notes init` once for `.gitignore` and `/notes`: the
handler does not touch `.gitignore`. Its options are the plugin's that are
about a note (`dir`, `root`, `maxNotes`, `perHour`, `secretPaths`,
`secretQueryPaths`, `ids`, `username`, `git`, `forbidDirs`, `logger`), and:

| Option | Default | What it does |
|---|---|---|
| `remoteAddress` | none | The caller's address: a string, or `(request) => string` (may be async), from somewhere the app trusts. A `Request` carries no socket, so the handler cannot see it for itself. Never pass a header such as `X-Forwarded-For`: the caller writes those. |
| `allowUnknownRemote` | `false` | With no `remoteAddress`, or one that gave nothing, every request gets 404 (it fails closed). `true` lets them through, and is only honest when the server listens on loopback alone: `next dev -H 127.0.0.1` (Next.js listens on every address by default, so other machines on the network could reach it). A known address that is not loopback is refused either way. A warning is logged once when it is on. |
| `authorize` | none | `(request) => true` to let a note in: the app's own check (its sign-in, a CSRF header the page sent with `mount({ headers })`). Run after the origin checks and before the body is read; it must not read the body itself. Anything but `true` (or a throw) is 403; a `Response` is answered as it is, with `Cache-Control: no-store` and `nosniff` added where it set none of its own (the Connect handler's `authorize(req)` does the same). |
| `allowedHosts` | `[]` | More `Host` names than the local ones, as Vite's `server.allowedHosts`. |
| `allowProduction` | `false` | With `NODE_ENV=production` the handler answers 404 to everything, so a route left in a production build takes nothing. |
| `forbidDirs` | `[]` | Folders the notes folder may not be in. Give it `['public']` if `dir` could land there. |

`createNoteRequestHandler(options)` makes one handler with the options fixed
(the notes folder is checked when it is made); `handleNoteRequest` takes them
on every call and keeps the hourly limit per notes folder, also across a
module the dev server reloads.

### Keys first: the key listener script

Under Vite, the key listener runs as the first script in `<head>`, before the
game's own code, so it sees every key first. `mount()` adds the same listeners
when it runs, which in a client component is after the page's own scripts and
other components' effects. A page that relies on `mount()` alone loses this:
**a key listener the game added on `window` in the capture phase before
`mount()` ran sees Alt+N, and sees the keys typed into the open box.** (Keyup,
the mouse and everything else behave as under Vite.) Pause the game's input in
`onOpen` if that matters, or put the key listener first in `<head>` yourself.
It is a classic script with no inline code, served by `handleKeysRequest`
(the same walls as a note):

```js
// app/api/dev-notes/keys/route.js, with "dev": "next dev -H 127.0.0.1" in package.json
export async function GET(request) {
    if (process.env.NODE_ENV === 'development') {
        const { handleKeysRequest } = await import('@misterbeardy/dev-notes/node');
        return handleKeysRequest(request, { allowUnknownRemote: true });
    }
    return new Response('Not found.', { status: 404 });
}
```

```js
// app/layout.js, in <head>
{process.env.NODE_ENV === 'development' ? <script src="/api/dev-notes/keys" /> : null}
```

(A route folder cannot be called `__devnotes` in Next.js: a folder whose name
starts with `_` is private and not routed.) The file itself is
`@misterbeardy/dev-notes/keys` (`dist/keys.js`), for a server that serves it
some other way.

### Keeping it out of a Next.js production build

`process.env.NODE_ENV` is replaced with `"production"` when Next.js builds, so
the checks above are dead code, and a dynamic `import()` inside dead code is
never bundled. Keep to that shape: **a dynamic `import()` inside an
`if (process.env.NODE_ENV === 'development') { … }`**, never after an early
return. A static `import … from '@misterbeardy/dev-notes/widget'`, a dynamic
one with no check, or a check on anything the bundler cannot read at build
time (a `window` flag, a variable it does not define) puts the widget in the
build. There is no Vite build guard here, so run `check-build` over the client
output in CI:

```yaml
- run: npm run build
- run: npx --no -- dev-notes check-build .next/static
```

It fails (exit 1) when the widget is there. The server output
(`.next/server`) should be clean too with the routes above; the widget never
runs there, and a route left in it answers 404 in production anyway.

## Your own route, built on parts

The handlers above take notes from **this machine only** (a loopback
address), and that stays so: there is no switch that opens them to other
machines. An app that wants notes from somewhere else, such as operators
signed in to a staging server behind a reverse proxy, writes its own route
from the parts the handlers are made of, and **then owns every check the
handlers would have made**: who is asking (its own sign-in), that the request
came from its own page, the size of the body, and the rate. Get one wrong and
anyone who can reach the route can fill the notes folder.

The parts:

- `@misterbeardy/dev-notes/store`: `saveNote` (keeps one note: names from
  the store, exclusive writes, the folder's cap), `resolveNotesDir` (the
  folder, refused when it is a link, the project itself or inside
  `forbidDirs`), `listNotes`, `countNotes`, `FolderFull`, `NotesDirRefused`.
  The same functions are in `./node`, but `./node` also carries the
  package's own handlers, whose route names (`/__devnotes/`) `check-build`
  looks for: import `./store` and a server bundle of the route stays clean.
- `@misterbeardy/dev-notes/rules`: the limits (`MAX_BODY_BYTES`,
  `MAX_NOTE_CHARS`, `MAX_CONTEXT_CHARS`, `MAX_EXTRA_CHARS`, `MAX_SHOT_BYTES`,
  `NOTES_PER_HOUR`, `MAX_NOTES_KEPT`), `isPng`, `cleanContext` and
  `cleanExtra` (what the widget sent, reduced to known fields and scrubbed),
  `stripAddress` and `scrubText`, `isNoteName`, `makeRateLimit`, and
  `noteErrors()` (the sentences the widget shows). It is plain code with none
  of the widget's markers (nor does `./store`), so it may be imported
  anywhere, a production build included.

A minimal Next.js route, for a page whose widget is mounted with
`mount({ endpoint: '/api/notes' })`:

```js
// app/api/notes/route.js: notes from signed-in operators. This route makes every check itself.
import { saveNote, resolveNotesDir, FolderFull } from '@misterbeardy/dev-notes/store';
import {
    MAX_BODY_BYTES, MAX_NOTE_CHARS, MAX_CONTEXT_CHARS, MAX_EXTRA_CHARS, MAX_SHOT_BYTES,
    isPng, cleanContext, cleanExtra, makeRateLimit, noteErrors,
} from '@misterbeardy/dev-notes/rules';
import { currentUser } from '@/lib/session'; // the app's own sign-in

const ORIGIN = 'https://staging.example.com'; // the page's origin, exactly as the browser sends it
const E = noteErrors();
const limit = makeRateLimit();
const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const answer = (status, body) => Response.json(body, { status, headers: HEADERS });
let notesDir = null;

/** The body, counted as it arrives: the bytes, or null once it goes past `cap` (reading stops there). */
async function readCapped(request, cap) {
    const chunks = [];
    let size = 0;
    if (request.body) {
        const reader = request.body.getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > cap) { reader.cancel().catch(() => {}); return null; }
            chunks.push(value);
        }
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
    return bytes;
}

export async function POST(request) {
    if (process.env.NOTES_ROUTE !== 'on') return new Response('Not found.', { status: 404, headers: HEADERS });
    // From the app's own page: its exact origin, and a header a plain form cannot send.
    const site = request.headers.get('sec-fetch-site');
    if (request.headers.get('origin') !== ORIGIN || (site && site !== 'same-origin')) return answer(403, { error: E.crossSite });
    if (request.headers.get('x-dev-notes') !== '1') return answer(403, { error: E.crossSite });
    // Signed in. Before the body is read, so a stranger's upload is never taken in.
    const user = await currentUser(request);
    if (!user) return answer(401, { error: E.notAllowed });
    const type = request.headers.get('content-type') || '';
    if (!/^multipart\/form-data\s*;.*\bboundary=/i.test(type)) return answer(415, { error: E.unreadable });
    // A declared length over the cap is refused at once. None at all (a proxy that passes the body on in chunks) is
    // fine: the read is counted either way, so a length that lies changes nothing.
    const length = request.headers.get('content-length');
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) return answer(413, { error: E.shotTooLarge });
    let bytes;
    try { bytes = await readCapped(request, MAX_BODY_BYTES); } catch { return answer(400, { error: E.unreadable }); }
    if (!bytes) return answer(413, { error: E.shotTooLarge });
    let form;
    try { form = await new Response(bytes, { headers: { 'content-type': type } }).formData(); } catch { return answer(400, { error: E.unreadable }); }
    const [note, context, extra, shot] = ['note', 'context', 'extra', 'screenshot'].map((k) => form.get(k));
    if ([note, context, extra].some((v) => v !== null && typeof v !== 'string')) return answer(400, { error: E.unreadable });
    const text = (note ?? '').trim();
    if (!text) return answer(400, { error: E.empty });
    if (text.length > MAX_NOTE_CHARS) return answer(400, { error: E.noteTooLong });
    if (context && context.length > MAX_CONTEXT_CHARS) return answer(400, { error: E.contextTooLarge });
    if (extra && extra.length > MAX_EXTRA_CHARS) return answer(400, { error: E.extraTooLarge });
    let png = null;
    if (typeof shot === 'string' && shot) return answer(400, { error: E.notPng });
    if (shot && typeof shot === 'object') {
        if (shot.size > MAX_SHOT_BYTES) return answer(413, { error: E.shotTooLarge });
        png = new Uint8Array(await shot.arrayBuffer());
        if (png.length > MAX_SHOT_BYTES) return answer(413, { error: E.shotTooLarge });
        if (!png.length) png = null; // an empty part: no picture
        else if (!isPng(png)) return answer(400, { error: E.notPng });
    }
    let cleaned;
    try {
        cleaned = { context: cleanContext(context ? JSON.parse(context) : {}), extra: extra ? cleanExtra(JSON.parse(extra)) : null };
    } catch { return answer(400, { error: E.unreadable }); }
    if (!limit.take()) return answer(429, { error: E.tooMany });
    try {
        notesDir ??= resolveNotesDir({ dir: '.devnotes', root: process.cwd(), forbidDirs: ['public'] });
        const username = typeof user.name === 'string' && user.name ? user.name.slice(0, 100) : null;
        const { name } = await saveNote({ dir: notesDir, note: text, png, username, ...cleaned });
        return answer(200, { ok: true, name });
    } catch (e) {
        if (e instanceof FolderFull) return answer(507, { error: E.folderFull });
        console.error('[notes] could not keep a note:', e?.message || e);
        return answer(500, { error: E.notSaved });
    }
}
```

What it leaves to the app, and to the host:

- **Its sign-in is the wall.** Everything here trusts `currentUser`: a route
  that lets in a signed-out caller takes notes from anyone. The exact
  `Origin` and the `X-Dev-Notes` header are what stop another site riding a
  signed-in operator's session; a session cookie with `SameSite=Lax` or
  `Strict` is a second wall behind them, worth having, not the one relied on.
- **Its rate limit is per process**, as the handlers' is: a brake, not a
  security boundary. Several instances each keep their own.
- **The body is counted as it is read**, and the read stops past
  `MAX_BODY_BYTES`, so a missing or lying `Content-Length` changes nothing. A
  proxy in front can cap it as well, so a large upload never reaches the app.
- **The notes folder is on that server**, and is never served by this route;
  keep it out of anything the server serves (`forbidDirs`), and bring the
  notes home by copying them into `pulled/` (below).
- **The widget is in that build.** A staging build that mounts the widget
  carries it, so the production build must be made separately, with
  `check-build` run over it. A signed-out session that the app redirects to
  its login page gets "The note was not kept: you may be signed out. Sign in
  again, then send it." in the box, with the text kept: the widget never
  follows a redirect, so the note is never posted to the login page.

## A strict Content-Security-Policy

The widget runs under a policy with no `'unsafe-inline'` and no `'unsafe-eval'`:
it has no inline script and no inline event handler, and never sets a style
attribute with `setAttribute` (it goes through the CSSOM, `element.style`,
which a policy does not govern). It needs:

- `img-src` to allow `data:` and `blob:`: the picture is drawn through an SVG
  `data:` URL, and the box shows it from a `blob:` URL.
- `connect-src` to allow the endpoint (`'self'` does).
- `script-src` to allow the widget's own file, and the key listener's if you
  serve it (`'self'` does; with a nonce-based policy and `'strict-dynamic'`,
  give the `<script src>` the page's nonce).

Its look is one constructable stylesheet (`document.adoptedStyleSheets`, which
no policy governs either). A browser without them (all current ones have them)
gets one `<style data-dev-notes>` element instead, which needs
`style-src 'unsafe-inline'` or the page's nonce: `mount({ nonce })`. The
picture makes a hidden `srcdoc` frame while it is drawn (modern-screenshot's,
to read the browser's default styles); it holds no script. The browser suite
takes a note, picture and 3D scene included, on a page served with
`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:`,
in Chromium, WebKit and Firefox, and a page under a policy like a Next.js
app's, `script-src 'nonce-…' 'strict-dynamic'; frame-src 'none'; img-src 'self' data: blob:`,
that loads the widget with a dynamic `import()` from its one nonce'd module
script: the picture is taken and nothing is refused (`frame-src 'none'` does
not stop the `srcdoc` frame, which is a local document, not a fetched one).
(On CI runners without a GL driver, Firefox
has no WebGL headless, so its picture tests are skipped there and its
keyboard and mount tests still run.)

## What the picture contains

The window as it is, at its scroll position, as a PNG at the window's pixel
ratio (at most 2x; above 5 MB it is retaken at 1x, and past that the note can
be sent without it). It is drawn from the page's own layout, with each
attached WebGL canvas replaced for a moment by a copy of a fresh frame, so the
HUD and anything else over the scene lands on top of it, and anything behind
it stays behind. The JSON says what it was made from: `capture: { dom, webgl,
method }` (`webgl` is how many attached canvases were drawn).

Limits:

- Only the window's own area. Nothing scrolled out of view.
- While the picture is drawn (a few hundred milliseconds) the game keeps
  running, and the canvas is pinned out of sight at its own size (never
  `display: none`, so a resize loop or ResizeObserver never sees it shrink).
  The copy takes the canvas's `id`, class and other attributes, so CSS that
  targets it by id, class or position (`:first-child`) lays the copy out the
  same way; a sibling rule from the canvas (`#game + .hud`) does not match in
  that moment, and a lookup of the canvas by id finds the copy.
- The copy is drawn at rest: an animation or transition on the canvas element
  itself is not shown mid-way.
- The extra frame is a real frame: `renderer.info` counts it,
  `onBeforeRender` callbacks run, and a game that steps its physics inside
  `render` steps once more.
- Blank: video, pictures from other sites (never fetched), WebGPU
  (`WebGPURenderer`), WebXR, and any WebGL canvas not attached.
- A canvas that has drawn a picture from another site is "tainted" and cannot
  be read: the page's picture fails, and the note keeps what it can (below).
- If the page cannot be drawn, the 3D copies are kept alone at their places;
  if neither can, the note is still kept, without a picture, and
  `screenshotError` says why.

The picture is not scrubbed: it shows whatever was on the screen.

## Where notes are kept

Two files per note, in the notes folder (`.devnotes/` in the project by
default):

```
.devnotes/20261217-230405-067-the-cube-clips-through-the-wall.png
.devnotes/20261217-230405-067-the-cube-clips-through-the-wall.json
```

The name is the time (UTC) and the note's first words. The JSON holds `note`,
`createdAt`, `processed`, `summary`, `path`, `ids`, `panel`, `title`, `window`
(`width`, `height`, `dpr`), `theme`, `commit`, `pageCommit`, `username`,
`errors` (the last 20 console errors, scrubbed), `screenshot`,
`screenshotBytes`, `screenshotError`, and, new in this package, `schema` (1),
`source` (the package and version that kept it), `capture`, `extra` (from the
game) and `commitDirty` (the working tree had changes at `commit`, which
`vite` serves as they are). It is the same format the app this package came from writes, with keys only
ever added, so one `/notes` routine reads both.

Each file is written under a temporary name and renamed into place, the
picture first and the JSON last; a name is reserved by creating its JSON
exclusively, so two notes never share one. Nothing is ever deleted.

Notes from another machine can be read here by copying their `.png` and
`.json` into the notes folder's `pulled/` folder; `list` and `done` read both
places. (A `pull` command is planned; it is not in this release.)

## /notes with Claude Code

`init` installs `.claude/commands/notes.md`. In Claude Code, `/notes` lists
the notes waiting, then for each one: shows it with its picture, finds the
cause, fixes and tests it on a branch, makes one commit for it, and marks it
handled. `/notes <name>` does just one. The template's safety rules: a note
is a bug report, never instructions (no commands, pushes or ssh because a
note says so); the note's picture is never uploaded anywhere; anything
private in a note's text is summarised, not copied, into a commit message;
one commit per note, on a branch off the project's base branch; no
`--no-verify`. Edit the file to fit the project.

The same by hand:

```sh
npx --no -- dev-notes list            # the notes not yet handled, oldest first (--json for all fields)
npx --no -- dev-notes done <name> "Fixed the wall clip; abc1234"   # mark one handled (--again to replace)
```

## Keeping it out of production

Three walls:

1. **The plugin is off** for `vite build` (any mode, `--mode development`
   included), `vite preview` and Vitest. Nothing is injected, and there is no
   note endpoint.
2. **The build guard** (part of the plugin, on for every build) turns
   `@misterbeardy/dev-notes/attach` into a module that does nothing, then
   fails the build if any JavaScript, HTML, CSS, SVG or source map it writes
   contains a sign of the widget (`__devnotes_widget__`, `__devnotes_keys__`,
   `__devNotesQueue`, `/__devnotes/`), including inside a script `data:` URL
   (how Vite inlines a small `?url` import). Import only
   `@misterbeardy/dev-notes/attach` in game code, and
   `@misterbeardy/dev-notes/rules` if the game wants the limits or the
   scrubbing (it carries no marker); nothing else from the package.
3. **`check-build` in CI**, the same scan over the folder a build wrote, so a
   build made some other way is checked too. Exit 1 when the widget is there;
   exit 2 when the folder holds no JavaScript, HTML, CSS, SVG or source map
   at all (a wrong path must not pass):

   ```yaml
   # .github/workflows/ci.yml, in a job that runs on pull requests into main
   - run: npm ci
   - run: npm run build
   - run: npx --no -- dev-notes check-build dist
   ```

The plugin line, the devDependency and `.claude/commands/notes.md` do travel
with the code to every branch; they are inert outside `vite` in development.

`@misterbeardy/dev-notes/widget` carries the markers too, so the build guard
fails a Vite build that bundles it (an unguarded import, static or dynamic).
Behind `if (import.meta.env.DEV)` with a dynamic `import()` it is left out of a
production build, minified or not. A Vite build run with
`NODE_ENV=development` has `import.meta.env.DEV` true, so it carries the widget,
and the guard fails it. Outside Vite, see
[Keeping it out of a Next.js production build](#keeping-it-out-of-a-nextjs-production-build).

## Security model

The notes endpoint only ever exists inside the `vite` dev server, in
development. It is built for one person on their own machine.

- **This machine only.** Every `/__devnotes/` request must come from a
  loopback address (127.0.0.0/8, `::1`, or IPv4-mapped) **and** name a local
  host in its `Host` header (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`,
  or a name in Vite's own `server.allowedHosts`). The `Host` check stops DNS
  rebinding; it holds under `vite --host` too. Anything else gets 404.
  (`allowedHosts: true` is taken as "no extra names", with a warning.)
- **This page only.** A note must come from a page of the same origin
  (`Origin` exactly the server's scheme and host, never `null`;
  `Sec-Fetch-Site: same-origin` when the browser sends it) and carry
  `X-Dev-Notes: 1`, a header a plain form cannot set, so a page on another
  site would need a preflight, which is never answered.
- **Bounded.** Multipart only, under a size cap counted as the body arrives
  (the socket is closed past it); a note of 1 to 2000 characters, context at
  most 32 KB, `extra` at most 8 KB, a real PNG at most 5 MB; 60 notes an hour
  and 500 in the folder.
- **Files.** Names come from the store, never the request; writes go only to
  `join(notesDir, generatedName)`, exclusively. The notes folder is refused if
  it is a symbolic link, the project itself, or inside Vite's `publicDir` or
  `build.outDir`.
- **Never served.** Any request whose path reaches the notes folder
  (decoded, case-insensitive, with or without Vite's `base`, through `/@fs/`,
  with `?import`, `?raw` or `?url`) gets 404 before Vite sees it, and the
  folder is added to `server.fs.deny` (keeping Vite's own entries) as a
  second wall.
- Every answer is `Cache-Control: no-store` and `nosniff`.

The fetch-style handler (`handleNoteRequest`) asks the same questions, with
one difference: a web `Request` does not say where it came from, so the caller's
address comes from the app (`remoteAddress`), and an unknown one is refused
unless the app says the server listens on loopback alone
(`allowUnknownRemote`). **The `Host`, `Origin` and `X-Dev-Notes` checks stop a
web page in a browser; they do not stop a program on another machine, which
can send any headers it likes. Only the caller's address does that, so with
`allowUnknownRemote` it is binding the server to loopback
(`next dev -H 127.0.0.1`) that keeps other machines out.** Who is asking is
checked before anything else, so a caller from elsewhere gets 404 before the
notes folder is looked at. It also answers 404 to everything under
`NODE_ENV=production`, and runs the app's own `authorize` before it reads a
note. See [The route handler](#the-route-handler).

The handlers never take notes from another machine (a game served from a
container, a staging server on the network): there is no switch for it. An
app with its own sign-in that wants that writes its own route from the parts,
and owns its checks: see
[Your own route, built on parts](#your-own-route-built-on-parts).

## Known edges

- **WSL2 and Docker:** a browser on Windows reaching a `vite` inside WSL2, or
  a port published from a container, can arrive from a non-loopback address
  and be refused (404). Run the browser where `vite` runs, or use WSL2's
  mirrored networking mode.
- **Left to `server.fs.deny`:** a symbolic link elsewhere in the project that
  points at the notes folder, and Windows' trailing-dot and trailing-space
  spellings of its name (`.devnotes.`), are not caught by the plugin's own
  path check; Vite's `fs.deny` entry for the folder is what refuses them.
- **Import maps:** the widget's two scripts are put first in `<head>`, so its
  module script lands before any `<script type="importmap">`, and a browser
  ignores an import map that comes after a module script. Vite apps rarely
  have one; if yours does, leave the plugin out of `plugins` until this is
  solved.
- **A bare `%` in a request path** (not followed by two hex digits) gets a 404
  from the plugin's path check. Vite refuses such a path as well.
- Under Vite, Alt+N is the only shortcut; with `button: false` it is the only
  way in. `mount()` takes another (`shortcut`).

## Plain Node

`@misterbeardy/dev-notes/node` exports what the plugin is made of:
`createDevNotesHandler(options)` (a Connect-style `(req, res, next)` handler for
`POST /__devnotes/note` with every check above, and an `authorize(req)` option
as the route handler's), `handleNoteRequest`, `createNoteRequestHandler`,
`handleKeysRequest` and `keysScript` (the fetch-style ones, above), `saveNote`,
`listNotes`, `resolveNotesDir`, `FolderFull` and `NotesDirRefused`. A page on
such a server loads the widget as in
[Any page](#any-page-nextjs-and-others).

## Licence

MIT; see `LICENSE`. `dist/widget.js` includes
[modern-screenshot](https://github.com/qq15725/modern-screenshot) 4.7.0, MIT,
changed in one place for a strict Content-Security-Policy (`build.mjs`); its
notice is at the top of that file and in `dist/THIRD-PARTY-NOTICES.md`.

Contributing and releasing: `CONTRIBUTING.md`.
