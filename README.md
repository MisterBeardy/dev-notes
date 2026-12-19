# @misterbeardy/dev-notes

Alt+N dev notes for Vite web games. While you play the game under `vite`, press
**Alt+N** (or the small **Note** button in the bottom-left corner): the widget
takes a picture of the window, the 3D scene included, then opens a box for one
line about what is wrong. The note, the picture and a little context (the
page's address, the window size, the last console errors, the commit) are kept
as two files in the project's `.devnotes/` folder, which git ignores. Later,
`/notes` in Claude Code works through them one at a time.

It runs only under `vite` in development. A production build never carries it,
and the build fails if anything of it slips in.

- [Install](#install) · [Vite setup](#vite-setup) · [Three.js](#threejs-the-3d-scene-in-the-picture)
  · [Keyboard and mouse](#the-keyboard-the-mouse-and-pausing)
- [What the picture contains](#what-the-picture-contains) · [Where notes are kept](#where-notes-are-kept)
  · [/notes with Claude Code](#notes-with-claude-code)
- [Keeping it out of production](#keeping-it-out-of-production) · [Security model](#security-model)
  · [Known edges](#known-edges) · [Plain Node](#plain-node) · [Licence](#licence)

## Install

As a development dependency, pinned to a release tag (there is no npm
registry release):

```sh
npm install -D github:MisterBeardy/dev-notes#v0.1.0
```

It needs Node 20 or newer and Vite 6.4.6+, 7.3.8+ or 8.3.7+ (older Vite
releases lack the 2025 and 2026 `server.fs.deny` fixes this relies on). It has
no runtime dependencies: the browser side is prebuilt in `dist/`.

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

## What the picture contains

The window as it is, at its scroll position, as a PNG at the window's pixel
ratio (at most 2x; above 5 MB it is retaken at 1x, and past that the note can
be sent without it). It is drawn from the page's own layout, with each
attached WebGL canvas replaced for a moment by a copy of a fresh frame, so the
HUD and anything else over the scene lands on top of it, and anything behind
it stays behind. The JSON says what it was made from: `capture: { dom, webgl,
method }` (`webgl` is how many attached canvases were drawn).

Limits in 0.1.0:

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
places. (A `pull` command is planned; it is not in 0.1.0.)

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
   `@misterbeardy/dev-notes/attach` in game code, nothing else from the
   package.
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

Not in 0.1.0: taking notes from another machine (a game served from a
container or a server on the network). That will come back with a mandatory
token, not as an open switch.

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
- Alt+N is the only shortcut in 0.1.0; with `button: false` it is the only
  way in.

## Plain Node

`@misterbeardy/dev-notes/node` exports what the plugin is made of:
`createDevNotesHandler(options)` (a Connect-style `(req, res, next)` handler for
`POST /__devnotes/note` with every check above), `saveNote`, `listNotes`,
`resolveNotesDir`, `FolderFull` and `NotesDirRefused`. Serving the widget's
files (`dist/keys.js`, then `dist/widget.js`) from another server is possible
but not documented in 0.1.0; the Vite plugin is the supported way in.

## Licence

MIT; see `LICENSE`. `dist/widget.js` includes
[modern-screenshot](https://github.com/qq15725/modern-screenshot) 4.7.0, MIT;
its notice is at the top of that file and in `dist/THIRD-PARTY-NOTICES.md`.

Contributing and releasing: `CONTRIBUTING.md`.
