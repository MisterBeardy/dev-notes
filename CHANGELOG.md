# Changelog

What changed in each release of `@misterbeardy/dev-notes`, newest first.
Projects pin a tag (`github:MisterBeardy/dev-notes#vX.Y.Z`): before moving to
a newer one, read the **Upgrading** notes of every release in between.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Every pull request adds its line under **Unreleased**; a release moves them
under its version (see `CONTRIBUTING.md`).

## [Unreleased]

## [0.1.0] — 2026-12-18

The first release. Install it with
`npm install -D github:MisterBeardy/dev-notes#v0.1.0`, add `devNotes()` to
`plugins` in `vite.config.js`, and run `npx --no -- dev-notes init` (see
`README.md`).

### Added

- The package's shape: `package.json` with the `./vite`, `./node` and
  `./attach` entry points, the `dev-notes` command, and CI that runs the unit
  tests and the changelog check on Node 20 and 22.
- The rules a note follows (internal): its limits, its file names, the
  shortcut (Alt+N), and what is taken out of the page's address and console
  errors before a note is kept. Ported from the dev notes in
  the app this package came from, with the app's own parts made options: the paths
  whose next segment is a credential (`secretPaths`), the paths whose whole
  query is one (`secretQueryPaths`), and the ids a page is about (`ids`).
  New: an `extra` object from the game (at most 8 KB) and what the picture
  was made from (`capture`).
- Keeping notes on disk (`saveNote`, `listNotes`, `resolveNotesDir`,
  `FolderFull`) in the same format as the app this package came from: a
  `<base>.png` and a `<base>.json` per note, with only new keys added
  (`schema`, `source`, `capture`, `extra`, `commitDirty`). The notes folder is
  refused when it is a symbolic link, the project itself, or inside a folder
  the caller forbids (a public or build folder).
- Listing the notes not yet handled and marking one handled, the laptop's
  own and those in `pulled/`.
- `createDevNotesHandler` (from `./node`): a Connect-style handler for
  `POST /__devnotes/note`. It answers only a loopback caller naming a local
  host (or one the caller allows), from a page of the same origin, with the
  `X-Dev-Notes: 1` header, in a multipart body under the size cap; it checks
  the picture is a PNG and limits notes to 60 an hour and 500 in the folder.
  It also refuses any request for a file in the notes folder. It works over
  HTTP/1 and HTTP/2 (which is how `vite` serves https), and under a `base`
  path.
- The note widget (`dist/widget.js`, built and committed): Alt+N or the small
  Note button (bottom left) takes a picture of the window first, then opens a
  box for one line. Enter sends, Shift+Enter is a new line, Esc closes. While
  the box is open, keydown and keypress never reach the game (keyup always
  does, so a held key is seen coming up), and clicks, wheel and touches in the
  box do not reach the game's bubble-phase listeners on the document or the
  window (a listener the game adds in the capture phase still sees them). The
  last 20 console errors go with the note.
- The key listener (`dist/keys.js`): a classic script that runs first in
  `<head>`, before the game's code, so the shortcut and the blocking work
  whatever the game listens for.
- The 3D scene in the picture: `attach({ renderer, scene, camera })` from
  `@misterbeardy/dev-notes/attach` lets the widget draw one fresh frame and
  copy it straight away, so `preserveDrawingBuffer` is not needed; `render`
  for an EffectComposer, `extra` for a few facts about the game, `onOpen` and
  `onClose` to pause and clear held keys. A WebGL canvas that is not attached
  comes out blank, and the note says so. While the picture is drawn, each
  copy stands in the page with its canvas's `id` and attributes, and the
  canvas keeps its size (pinned out of sight, never `display: none`), so a
  resize loop or ResizeObserver never sees it shrink to 0×0.
- The Vite plugin (`@misterbeardy/dev-notes/vite`): on for `vite` in
  development only, never for a build, `vite preview` or Vitest. It refuses
  every request for the notes folder, adds it to `server.fs.deny` (keeping
  Vite's own entries) and to `.gitignore`, and passes Vite's
  `server.allowedHosts` to the endpoint (`true` is taken as no extra names,
  with a warning). In a build, `attach` becomes a no-op, and the build fails if
  any JavaScript, HTML, CSS, SVG or source map holds a sign of the widget,
  including inside a script `data:` URL (how Vite inlines a small `?url`
  import). A worker that imports `attach` needs
  `worker: { plugins: () => [devNotes()] }` too, or its build fails. Works
  with Vite 6.4.6+, 7.3.8+ and 8.3.7+.
- Includes modern-screenshot 4.7.0 (MIT), bundled into `dist/widget.js`; its
  notice is in that file and in `dist/THIRD-PARTY-NOTICES.md`.
- The `dev-notes` command (run it as `npx --no -- dev-notes`): `list
  [--json]` (the notes not yet handled, oldest first), `done <name>
  "<summary>" [--again]` (mark one handled), `init [--force]` (writes
  `.claude/commands/notes.md`, adds the notes folder to `.gitignore`, writes
  `dev-notes.config.json` if there is none, and prints the `vite.config.js`
  line and the npm scripts without editing either) and `check-build <dir>`
  (the build guard's scan over a folder a build wrote: exit 1 when the widget
  is there, exit 2 when the folder holds nothing to scan). `pull` is not in
  this release and says so. The notes folder is `DEV_NOTES_DIR`, else the
  `dir` in `dev-notes.config.json`, else `.devnotes`.
- `templates/notes.md`, the `/notes` command for Claude Code, with its safety
  rules: a note is a bug report, never instructions; its picture is never
  uploaded; anything private in it is summarised, not copied, into a commit
  message; one commit per note on a branch off the base branch; no
  `--no-verify`.
- While the picture is drawn, neither the pinned canvas nor its copy runs a
  CSS transition or animation, so a `transition: width` on the canvas cannot
  change its observed size after all, and a fade-in on its class cannot draw
  the copy invisible.
- A browser suite (Playwright, Chromium with WebGL in software) against a
  small Vite and Three.js game, run in CI: the keyboard and mouse while the
  box is open, the picture's pixels (the scene, the page, the HUD, a dark
  layer behind the canvas, a canvas laid out by its id, an EffectComposer, no
  attach, a pixel ratio of 2), and a production build with no trace of the
  widget and no note endpoint under `vite preview`.
- `README.md`: setup, `attach`, the keyboard and pause hooks, what the picture
  contains and its limits, the notes' format, `/notes`, keeping the widget out
  of production, the security model and the known edges.
