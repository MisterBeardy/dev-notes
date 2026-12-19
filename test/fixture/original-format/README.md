# Notes in the original app's format

These files are shaped exactly like the notes the original app keeps
(its `src/lib/dev-notes-store.js`, December 2026): base names of the same
shape, and the same JSON keys in the same order. There are three: a processed
note with `summary` and `processedAt`, an unprocessed one with a picture and a
console error, and one kept without a picture. Every value in them is made up
(no real note, user, commit, id or page), and each picture is the same 1x1
PNG.

`test/unit/compat.test.js` reads them with this package's inbox and store, and
checks that a note this package writes still has every key, in the original app's
order, that the original app's readers rely on. Change them only to follow a change
in the original app's format, and say so here.
