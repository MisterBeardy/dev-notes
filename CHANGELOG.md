# Changelog

What changed in each release of `@misterbeardy/dev-notes`, newest first.
Projects pin a tag (`github:MisterBeardy/dev-notes#vX.Y.Z`): before moving to
a newer one, read the **Upgrading** notes of every release in between.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Every pull request adds its line under **Unreleased**; a release moves them
under its version (see `CONTRIBUTING.md`).

## [Unreleased]

### Added

- `mount()` options for the box's look (#7), all optional, the Vite plugin
  passing the same names through: `placeholder` (the box's sample text, `''`
  for none), `accent` and `accentText` (the Send button and focus rings, any
  CSS colour; a value that is not a colour, or that contains `;`, braces,
  angle brackets or a backslash, is ignored; a value with `var()` in it is
  taken as given),
  `corner` (where the Note button sits: `'bottom-left'`, the default,
  `'bottom-right'`, `'top-left'`, `'top-right'`) and `toast` (where "Note
  kept." shows: `'top'` or `'corner'`).
- The accent also follows the page's own `--dev-notes-accent` and
  `--dev-notes-on-accent` custom properties, set on `:root` or any ancestor,
  with no option. That property is not checked: a value that is not a colour
  can leave the Send button with no background. The `accent` and
  `accentText` options are set through the CSSOM; the page property is plain
  `var()` in the widget's stylesheet. Both work under a strict `style-src`.

### Changed

- The box's sample text is "What's wrong here, or what should change?", for
  any page, in place of "The cube clips through the wall here" (#7).
- "Note kept." shows centred at the top of the window, clear of every corner,
  instead of in the Note button's place in the bottom-left corner, where a
  Next.js app's dev-tools badge covered it (#7). The button stays where it is
  while the line shows. `toast: 'corner'` puts it back.

### Fixed

- Screen readers announce "Note kept." (#8). A live region that was added to
  the page with its words already in it was often not read out (VoiceOver,
  NVDA). An empty, visually hidden one is now in the page from mount, and
  only its text changes; the visible line no longer carries `role="status"`,
  so the message is not read twice.

### Upgrading

- A test that finds "Note kept." by its text now finds two elements (the
  visible line and what a screen reader hears), which Playwright refuses as
  ambiguous: use `.dn-sent` for the visible line, or `getByRole('status')`
  for what is read out.
- Otherwise nothing to change. A page that wants the old look sets
  `placeholder: 'The cube clips through the wall here'` and `toast: 'corner'`.
  A Next.js app whose dev-tools badge sits bottom left (the default) gives the
  button another corner: `corner: 'bottom-right'`.

## [0.3.0] — 2026-12-19

Install: `npm install -D github:MisterBeardy/dev-notes#v0.3.0`

### Added

- `@misterbeardy/dev-notes/rules` (`src/core/rules.js`): the limits
  (`MAX_BODY_BYTES`, `MAX_NOTE_CHARS`, `MAX_SHOT_BYTES` and the rest), `isPng`,
  `cleanContext`, `cleanExtra`, `stripAddress`, `scrubText`, `isNoteName`,
  `makeRateLimit` and `noteErrors()`; and `@misterbeardy/dev-notes/store`
  (`src/node/store.js`): `saveNote`, `resolveNotesDir`, `listNotes`,
  `countNotes`, `FolderFull`, `NotesDirRefused`, the same functions `./node`
  has, without the package's handlers. For an app that writes its own note
  route. Neither carries the widget's build markers: a test bundles each for
  production and runs `check-build` over it, so either may be imported
  anywhere (`./node` carries the handlers' `/__devnotes/` route names).
- README, "Your own route, built on parts": a Next.js route that makes its own
  checks (the exact origin, `X-Dev-Notes`, the app's sign-in before the body
  is read, multipart only, the body counted as it is read and cut off past
  the cap whatever `Content-Length` says, the field limits, a real PNG, the
  rate) and keeps the note with `saveNote`, for notes from another machine
  such as a staging server. The app then owns those checks; the package's
  handlers stay loopback-only, with no switch to open them. A unit test runs
  the README's block as written (a lying length, a chunked body with no
  length, a body that is not multipart, a folder that cannot be written), and
  another bundles it for the server and runs `check-build` over the result.
- The browser suite mounts the widget on a page under a policy like a Next.js
  app's (`script-src 'nonce-…' 'strict-dynamic'; frame-src 'none'; img-src
  'self' data: blob:`), loaded with a dynamic `import()` from a nonce'd module
  script: the picture is taken, modern-screenshot's hidden `srcdoc` frame is
  made (`frame-src 'none'` does not refuse it), and no violation is reported.
  It needs no WebGL, so it runs in Chromium, WebKit and Firefox with no skip.

### Changed

- The widget no longer follows a redirect from the endpoint (`fetch` with
  `redirect: 'manual'`). An answer that is a redirect (an app sending a
  signed-out session to its login page) shows "The note was not kept: you may
  be signed out. Sign in again, then send it." and keeps the text in the box.
  Before, a 302 was followed and the box said the server answered 200, a 307
  or 308 posted the note again, picture included, to wherever it pointed, and
  a login page that refused that POST made the box say it answered 405.
- Wording that assumed a dev server on the writer's machine: "This dev server
  did not let that note in." is "The server did not let that note in."; "500
  notes are waiting in this project." is "500 notes are waiting here."; "That
  note did not come from this page." is "That note did not come from a page of
  this site."; the box's hint says "Kept here only" for "Kept in this project
  only"; "the dev server answered 500" and "Could not reach the dev server"
  say "the server".
- `handleNoteRequest` and `createNoteRequestHandler`: a `Response` returned by
  `authorize` gets `Cache-Control: no-store` and `X-Content-Type-Options:
  nosniff` where it set none of its own, as every other answer has them (the
  Connect handler already added them).
- README: game code may import `./rules` as well as `./attach` (Keeping it out
  of production).

### Upgrading

- A test or a page that matched the old sentences (above) needs the new ones.
- An endpoint that answers a note with a redirect it means (a trailing-slash
  redirect, say) now gets the signed-out message: point `mount({ endpoint })`
  at the final address.

## [0.2.0] — 2026-12-18

Install it with `npm install -D github:MisterBeardy/dev-notes#v0.2.0`. Nothing
to change for a Vite game (see Upgrading); a page without Vite starts from
"Any page: Next.js and others" in `README.md`.

### Added

- `@misterbeardy/dev-notes/widget`: the note widget for a page Vite does not
  serve (a Next.js app, say). `mount({ endpoint, commit, button, shortcut,
  headers, nonce })` returns `{ unmount, attach, open, close }`; call it from a
  client component's effect, behind a development-only check with a dynamic
  `import()` (README, "Any page"). `commit` is kept as the note's `pageCommit`;
  `shortcut` is `true` (Alt+N), `false` (the button only) or a function of the
  keydown event; `headers` adds headers to the note request (never
  `Content-Type`, `Content-Length`, `Origin`, `Cookie`, `Host` or
  `X-Dev-Notes`). Mounting again while one is mounted returns that one and
  ignores the new options. `unmount()` takes every part of it away and keeps
  what was attached for the next `mount()`, so React's StrictMode is fine;
  after it the key listener takes no key, Alt+N included, until the next
  `mount()`. An unmount while the picture is drawn or the note is on its way
  is safe: the earlier call finishes without touching the page or the keys,
  and a `mount()` made meanwhile works as usual. The dynamic `import()` goes inside the
  `if (process.env.NODE_ENV === 'development')`, never after an early return
  (Next's webpack build and esbuild keep the code after an early return in a
  production bundle).
- `handleNoteRequest(request, options)` and `createNoteRequestHandler(options)`
  in `./node`: the note endpoint for a route handler that takes a web `Request`
  and returns a `Response` (a Next.js App Router route). They take a note with
  the same code as the Vite plugin's endpoint, so every check is the same
  (same origin, `X-Dev-Notes`, the size cap, a real PNG, the hourly limit and
  the folder's cap, never serving the notes folder), and the unit tests run one
  table of refusals through both. A `Request` has no socket, so the caller's
  address comes from `remoteAddress` (a string or a function); an unknown one
  is refused with 404 unless `allowUnknownRemote: true`, which is for a server
  listening on loopback alone (`next dev -H 127.0.0.1`) and logs a warning
  once. The address and `Host` are checked before the notes folder is looked
  at. Under
  `NODE_ENV=production` they answer 404 to everything unless
  `allowProduction: true`. The hourly limit holds across calls and across a
  route module the dev server reloads.
- `authorize(request)`, on both the fetch-style handler and
  `createDevNotesHandler`: the app's own check (its sign-in, a CSRF header),
  run after the origin checks and before the body is read (it must not read
  the body). Only `true` lets a note in; a `Response` from it is answered as
  it is, by both handlers; anything else, or a throw, is 403 ("This dev
  server did not let that note in.").
- `@misterbeardy/dev-notes/keys` (`dist/keys.js`) and `handleKeysRequest` /
  `keysScript` in `./node`: the key listener as a classic script, for a page
  that wants the widget to see every key before its own code does (put it
  first in `<head>`). Without it, `mount()` adds the same listeners when it
  runs, and a capture-phase key listener the page added on `window` before
  that sees Alt+N and the keys typed into the open box (README).
- The browser suite runs the picture specs in Firefox and WebKit as well as
  Chromium (which still runs everything), and a new spec mounts the widget on
  a page with no Vite under a strict Content-Security-Policy, with notes taken
  by `handleNoteRequest`. A browser with no WebGL headless on the machine skips
  only the tests that check the 3D scene, and the log says why (Firefox is
  asked to draw WebGL in software, `webgl.force-enabled`). On GitHub's ubuntu
  runners Firefox still has none ("Exhausted GL driver options"), so its
  picture tests skip there; its keyboard and mount tests run. Chromium and
  WebKit never skip: no WebGL there fails the test, so a broken setup cannot
  pass green. Each unit test has a 60-second limit and each CI job a time limit, so a hang fails instead of
  running on; the plugin tests no longer close Vite's dev server while it is
  still working in the background (with Vite 6 and 7 that left the test run
  unable to exit).
- Tests that `check-build` fails a bundle made without Vite (esbuild) when the widget, the key listener or an
  unguarded `attach` is in it, and passes one that loads them behind a
  `process.env.NODE_ENV` check; and that the Vite build guard fails a build
  with an unguarded `./widget` import and passes one behind
  `if (import.meta.env.DEV)`.

### Changed

- The widget works under a strict Content-Security-Policy (no
  `'unsafe-inline'`): its look is a constructable stylesheet
  (`document.adoptedStyleSheets`) instead of a `<style>` element (a browser
  without them still gets the element, with `nonce` when given), and the
  canvas is pinned for the picture through `element.style`, not
  `setAttribute('style')`. The picture needs `img-src data: blob:` (README, "A
  strict Content-Security-Policy").
- modern-screenshot, as bundled into `dist/widget.js`, is changed in one place:
  the stylesheet it makes for a page's `@import` rules is a constructable one.
  Chromium applied the page's policy to the `<style>` element it used, so under
  a strict policy the whole page picture failed (only the 3D scene was kept).
  Its notice says so.
- The build guard's message also says how to import `./widget` (a dynamic
  `import()` behind `if (import.meta.env.DEV)`).
- `package.json`: `sideEffects` names `dist/keys.js` (imported for its effect),
  and the description no longer says Vite only.

### Upgrading

- Nothing to do for a Vite game. The widget's `<style data-dev-notes>`
  element is gone from the page (it is an adopted stylesheet now, which always
  comes after the page's own styles). A game rule that restyled the widget
  (its `.dn-` classes or `--dn-` properties) and won only by coming later in
  the page than the widget's `<style>` now needs more specificity, such as
  `body .dn-box`.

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
