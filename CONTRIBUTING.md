# Contributing

Work happens on `dev`; `main` only moves at a release, so `main` is always
exactly the last one. Projects install a release tag
(`github:MisterBeardy/dev-notes#vX.Y.Z`), never a branch.

## Every change

- Branch from `dev` and open the pull request against `dev`, never `main`.
- Add a line under **Unreleased** in `CHANGELOG.md`: what changed, in terms a
  project using the package can see. Anything a project has to act on, or will
  notice, goes under **Upgrading**.
- Run `npm test` (the unit tests, `node --test`; the Vite plugin's tests run
  against Vite 8) and `npm run check` (the changelog). CI runs both on Node 20
  and 22, and the plugin's tests again against Vite 6 and 7
  (`DEVNOTES_VITE=vite6 npm run test:vite`).
- A change to the widget, the plugin, the handlers or the CLI also runs the
  browser suite: `npx --no -- playwright install chromium firefox webkit` once,
  then `npm run test:browser` (Playwright against the fixture pages in
  `test/fixture`: every spec in Chromium, drawing WebGL in software, and the
  picture specs in Firefox and WebKit too; `--project=chromium` runs one
  browser). Firefox with no WebGL headless on the machine skips the tests
  that check the 3D scene and says why (it does on GitHub's ubuntu runners:
  "Exhausted GL driver options"); Chromium and WebKit never skip, and fail
  instead (Chromium has WebGL everywhere through SwiftShader). None of that is ever
  fixed by loosening an assertion. CI runs all three.
- A change to the note endpoint's checks goes in `makeNoteKeeper`
  (`src/node/handler.js`), which both the Connect handler and the fetch-style
  one (`src/node/fetch.js`) use; `test/unit/fetch.test.js` runs the same
  refusals through both.
- A change under `src/widget/` (or to anything the widget imports) needs
  `npm run build`, and the rebuilt `dist/` committed with it: projects install
  the package from a git tag and never build it. CI fails when `dist/` is not
  what the build makes.
- The package has no runtime dependencies, and stays that way: the Node side is
  plain ESM, and anything the browser widget needs is bundled into `dist/`.
  The one change made to a bundled library (modern-screenshot, for a strict
  Content-Security-Policy) is made in `build.mjs`, which refuses to build if the
  code it changes is not found exactly once.
  Development dependencies are pinned exactly where a different version would
  change what is built (esbuild).
- A bug fix comes with the test that would have caught it. A change to what the
  note endpoint accepts comes with a test for the request it now refuses or
  allows.
- Never put a real person's name, address, host name or IP address into a
  test, a fixture or an example. Use `example.test`, `op`, `127.0.0.1`.
- Run the command as `npx --no -- dev-notes`, in docs and in CI, so `npx` never
  fetches a package of that name from the registry.

## Releasing

A release goes from `dev` to `main`:

1. **Open a version pull request against `dev`**, from an up-to-date `dev`:
   - In `CHANGELOG.md`, rename `## [Unreleased]` to
     `## [X.Y.Z] — YYYY-MM-DD` and add a fresh empty `## [Unreleased]` above
     it.
   - `npm version X.Y.Z --no-git-tag-version`, then `npm run check`.
   - Bump the install tag in `README.md` (`#vX.Y.Z` in the Install section,
     and anywhere else a tag is named) to the new version.
   - Commit as "Release X.Y.Z" and merge it into `dev`.
2. **Merge `dev` into `main` with a merge commit** (`gh pr merge --merge`),
   never a squash or a rebase: a squashed release leaves `main` with a commit
   `dev` does not have, and the next release shows conflicts.
3. **Tag `main`** with the changelog section as the notes:

   ```sh
   git checkout main && git pull
   awk -v v="X.Y.Z" '/^## \[/{p=index($0,"["v"]")} p' CHANGELOG.md | tail -n +2 > /tmp/notes.md
   gh release create vX.Y.Z --target main --title "vX.Y.Z" --notes-file /tmp/notes.md
   ```

Tag only after the version pull request is on `main`: the tag must point at a
commit whose `package.json` says the same version.
