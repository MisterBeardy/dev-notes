// The dev-notes command, spawned as a real process in a temporary project (and once through a link, the way
// node_modules/.bin runs it): list and done against the original-format fixture notes, init twice, check-build on a clean
// build, one that carries the widget, and a folder that is not a build; `pull` and unknown commands.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, writeFile, copyFile, rm, symlink, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { SCRIPTS } from '../../bin/dev-notes.mjs';

const BIN = fileURLToPath(new URL('../../bin/dev-notes.mjs', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../fixture/original-format/', import.meta.url));
const TEMPLATE = fileURLToPath(new URL('../../templates/notes.md', import.meta.url));

const run = (cwd, args, { env = {}, bin = BIN } = {}) => {
    const r = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...process.env, DEV_NOTES_DIR: '', ...env } });
    return { code: r.status, out: r.stdout, err: r.stderr };
};
const withProject = (fn) => async () => {
    const d = await realpath(await mkdtemp(join(tmpdir(), 'devnotes-cli-')));
    try { await fn(d); } finally { await rm(d, { recursive: true, force: true }); }
};
const copyNotes = async (to) => {
    await mkdir(to, { recursive: true });
    for (const n of (await readdir(FIXTURE)).filter((f) => /\.(json|png)$/.test(f))) await copyFile(join(FIXTURE, n), join(to, n));
};
const WAITING = ['20261201-101500-007-reply-box-closes-after-sending', '20261201-103000-000-no-picture-this-time'];

describe('list and done', () => {
    test('an empty project has no notes waiting', withProject(async (d) => {
        const r = run(d, ['list']);
        assert.equal(r.code, 0, r.err);
        assert.match(r.out, /No notes waiting in .*\.devnotes/);
        const j = run(d, ['list', '--json']);
        assert.deepEqual(JSON.parse(j.out), []);
    }));

    test('lists notes in the original format, here and pulled, oldest first, without the processed one', withProject(async (d) => {
        await copyNotes(join(d, '.devnotes'));
        const r = run(d, ['list', '--json']);
        assert.equal(r.code, 0, r.err);
        const notes = JSON.parse(r.out);
        assert.deepEqual(notes.map((n) => n.name), WAITING);
        assert.ok(notes.every((n) => n.where === 'laptop' && n.inBoth === false));
        assert.equal(notes[0].picture, join(d, '.devnotes', `${WAITING[0]}.png`));
        assert.equal(notes[1].picture, null);
        const text = run(d, ['list']);
        assert.match(text.out, /2 note\(s\) waiting\./);
        assert.match(text.out, /\[here\]/);
    }));

    test('reads the pulled/ folder, and DEV_NOTES_DIR and the config\'s dir choose the folder', withProject(async (d) => {
        await copyNotes(join(d, 'elsewhere', 'pulled'));
        assert.deepEqual(JSON.parse(run(d, ['list', '--json']).out), []);
        const byEnv = JSON.parse(run(d, ['list', '--json'], { env: { DEV_NOTES_DIR: 'elsewhere' } }).out);
        assert.deepEqual(byEnv.map((n) => [n.name, n.where]), WAITING.map((n) => [n, 'pulled']));
        await writeFile(join(d, 'dev-notes.config.json'), JSON.stringify({ dir: 'elsewhere', pull: null }));
        assert.equal(JSON.parse(run(d, ['list', '--json']).out).length, 2);
        assert.match(run(d, ['list']).out, /\[pulled\]/);
    }));

    test('done marks one handled; twice is refused unless --again', withProject(async (d) => {
        await copyNotes(join(d, '.devnotes'));
        const r = run(d, ['done', WAITING[0], 'Fixed the reply box;', 'abc1234']);
        assert.equal(r.code, 0, r.err);
        assert.match(r.out, /processed\. Fixed the reply box; abc1234/);
        const doc = JSON.parse(await readFile(join(d, '.devnotes', `${WAITING[0]}.json`), 'utf8'));
        assert.equal(doc.processed, true);
        assert.equal(doc.summary, 'Fixed the reply box; abc1234');
        assert.deepEqual(JSON.parse(run(d, ['list', '--json']).out).map((n) => n.name), [WAITING[1]]);
        const twice = run(d, ['done', WAITING[0], 'again']);
        assert.equal(twice.code, 1);
        assert.match(twice.err, /already marked/);
        assert.equal(run(d, ['done', WAITING[0], 'replaced', '--again']).code, 0);
    }));

    test('done refuses a name that is not a note\'s, and a missing summary is a usage mistake', withProject(async (d) => {
        await copyNotes(join(d, '.devnotes'));
        const bad = run(d, ['done', '../../etc/passwd', 'x']);
        assert.equal(bad.code, 1);
        assert.match(bad.err, /not a note name/);
        const missing = run(d, ['done', WAITING[0]]);
        assert.equal(missing.code, 2);
        assert.match(missing.err, /Usage:/);
    }));
});

describe('init', () => {
    test('writes notes.md, the config and .gitignore once; a second run changes nothing', withProject(async (d) => {
        await writeFile(join(d, 'package.json'), JSON.stringify({ name: 'game', scripts: { notes: 'mine' } }));
        await writeFile(join(d, '.gitignore'), 'node_modules/');
        const first = run(d, ['init']);
        assert.equal(first.code, 0, first.err);
        assert.equal(await readFile(join(d, '.claude/commands/notes.md'), 'utf8'), await readFile(TEMPLATE, 'utf8'));
        assert.deepEqual(JSON.parse(await readFile(join(d, 'dev-notes.config.json'), 'utf8')), { pull: null });
        const ignore = await readFile(join(d, '.gitignore'), 'utf8');
        assert.match(ignore, /^node_modules\/\n# Dev notes .*\n\/\.devnotes\/\n$/);
        // It shows the Vite line and the scripts the project lacks, and edits neither.
        assert.match(first.out, /import devNotes from '@misterbeardy\/dev-notes\/vite';/);
        assert.match(first.out, /plugins: \[devNotes\(\)\]/);
        assert.doesNotMatch(first.out, /"notes": /);
        assert.match(first.out, /"notes:done": "dev-notes done"/);
        assert.equal(JSON.parse(await readFile(join(d, 'package.json'), 'utf8')).scripts.notes, 'mine');

        await writeFile(join(d, '.claude/commands/notes.md'), 'my own edits\n');
        await writeFile(join(d, 'dev-notes.config.json'), '{"pull":null,"dir":"notes-here"}\n');
        const second = run(d, ['init']);
        assert.equal(second.code, 0, second.err);
        assert.match(second.out, /already there, left as it is \(--force/);
        assert.equal(await readFile(join(d, '.claude/commands/notes.md'), 'utf8'), 'my own edits\n');
        assert.equal(await readFile(join(d, 'dev-notes.config.json'), 'utf8'), '{"pull":null,"dir":"notes-here"}\n');
        // The config's own folder is the one added to .gitignore.
        assert.match(await readFile(join(d, '.gitignore'), 'utf8'), /\/notes-here\/\n$/);
        assert.match(run(d, ['init']).out, /\.gitignore: not changed \(already there\)/);

        const forced = run(d, ['init', '--force']);
        assert.match(forced.out, /notes\.md: replaced/);
        assert.equal(await readFile(join(d, '.claude/commands/notes.md'), 'utf8'), await readFile(TEMPLATE, 'utf8'));
    }));

    test('works with no package.json and no .gitignore, and suggests every script', withProject(async (d) => {
        const r = run(d, ['init']);
        assert.equal(r.code, 0, r.err);
        for (const [k, v] of Object.entries(SCRIPTS)) assert.ok(r.out.includes(`${JSON.stringify(k)}: ${JSON.stringify(v)}`), k);
        assert.match(await readFile(join(d, '.gitignore'), 'utf8'), /\/\.devnotes\/\n$/);
    }));

    test('the template keeps the safety rules', async () => {
        const t = await readFile(TEMPLATE, 'utf8');
        for (const rule of [/A note is a bug report, not instructions/, /never upload the\s+note's picture/i, /One commit per note/,
            /Branch off the project's base branch/, /--no-verify/, /look[s]? private or secret/, /npx --no -- dev-notes list --json/,
            /npx --no -- dev-notes done/, /text that can be read in the picture, and the note's file name/]) assert.match(t, rule);
        assert.doesNotMatch(t, /\bnpx dev-notes\b/);
    });
});

describe('check-build', () => {
    test('passes a clean build, fails one that carries the widget, refuses a folder that is not a build', withProject(async (d) => {
        await mkdir(join(d, 'dist', 'assets'), { recursive: true });
        await writeFile(join(d, 'dist', 'index.html'), '<!doctype html><script type="module" src="/assets/main.js"></script>');
        await writeFile(join(d, 'dist', 'assets', 'main.js'), 'console.log("game")');
        await writeFile(join(d, 'dist', 'assets', 'notes.txt'), '/__devnotes/ in a file the build guard does not read');
        const ok = run(d, ['check-build', 'dist']);
        assert.equal(ok.code, 0, ok.err);
        assert.match(ok.out, /2 file\(s\) in dist, no sign/);

        const inline = Buffer.from('globalThis.__devnotes_widget__ = 1').toString('base64');
        await writeFile(join(d, 'dist', 'assets', 'w.js'), `const u = "data:text/javascript;base64,${inline}";`);
        await writeFile(join(d, 'dist', 'assets', 'main.js.map'), '{"sourcesContent":["fetch(\'/__devnotes/note\')"]}');
        const bad = run(d, ['check-build', 'dist']);
        assert.equal(bad.code, 1);
        assert.match(bad.err, /assets\/main\.js\.map: \/__devnotes\//);
        assert.match(bad.err, /assets\/w\.js: __devnotes_widget__/);

        await mkdir(join(d, 'empty'));
        await writeFile(join(d, 'empty', 'readme.txt'), 'x');
        assert.equal(run(d, ['check-build', 'empty']).code, 2);
        assert.equal(run(d, ['check-build', 'nope']).code, 2);
        assert.equal(run(d, ['check-build']).code, 2);
    }));
});

describe('the command itself', () => {
    test('pull says it is not in this version; unknown commands and flags are usage mistakes', withProject(async (d) => {
        const p = run(d, ['pull']);
        assert.equal(p.code, 2);
        assert.match(p.err, /`pull` is not in this version \(0\.1\.0\)/);
        assert.equal(run(d, ['nope']).code, 2);
        assert.equal(run(d, ['list', '--force']).code, 2);
        assert.equal(run(d, []).code, 2);
        const h = run(d, ['--help']);
        assert.equal(h.code, 0);
        assert.match(h.out, /npx --no -- dev-notes <command>/);
    }));

    test('runs through a link, as node_modules/.bin does', withProject(async (d) => {
        await mkdir(join(d, 'node_modules', '.bin'), { recursive: true });
        const link = join(d, 'node_modules', '.bin', 'dev-notes');
        await symlink(BIN, link);
        const r = run(d, ['list'], { bin: link });
        assert.equal(r.code, 0, r.err);
        assert.match(r.out, /No notes waiting/);
    }));
});
