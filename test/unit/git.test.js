// Which commit a note was made at, and whether the tree had changes then.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { gitState } from '../../src/node/git.js';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });

test('not a repository: both null, no error', async () => {
    const d = await mkdtemp(join(tmpdir(), 'devnotes-git-'));
    try {
        assert.deepEqual(await gitState({ cwd: d }), { commit: null, dirty: null });
    } finally { await rm(d, { recursive: true, force: true }); }
});

test('a clean tree, then a changed one', async () => {
    const d = await mkdtemp(join(tmpdir(), 'devnotes-git-'));
    try {
        git(d, 'init', '-q');
        await writeFile(join(d, 'a.txt'), 'a');
        git(d, 'add', 'a.txt');
        git(d, '-c', 'user.name=test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'one');
        const sha = git(d, 'rev-parse', 'HEAD').toString().trim();
        assert.deepEqual(await gitState({ cwd: d }), { commit: sha, dirty: false });
        await writeFile(join(d, 'a.txt'), 'b');
        assert.deepEqual(await gitState({ cwd: d }), { commit: sha, dirty: true });
        await writeFile(join(d, 'a.txt'), 'a');
        await writeFile(join(d, 'new.txt'), 'n');
        assert.equal((await gitState({ cwd: d })).dirty, true);
    } finally { await rm(d, { recursive: true, force: true }); }
});

test('a folder that does not exist: both null', async () => {
    assert.deepEqual(await gitState({ cwd: join(tmpdir(), 'devnotes-git-nowhere-at-all') }), { commit: null, dirty: null });
});
