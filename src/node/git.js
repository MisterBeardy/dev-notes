// Which commit the project was at when a note was kept, and whether the working tree had changes then. A Vite dev
// server serves the files on disk, not a build, so "the commit" alone can be wrong about what the page ran:
// `commitDirty: true` says so.
//
// Two `git` calls through execFile (no shell), each with a timeout and a small output cap, and GIT_OPTIONAL_LOCKS=0 so
// `git status` never takes the index lock from under an editor or a commit in progress. Not a repository, no git
// installed, or a call that times out: both values are null, never an error.

import { execFile } from 'node:child_process';

const run = (args, { cwd, timeoutMs }) => new Promise((ok) => {
    execFile('git', args, {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
    }, (err, stdout) => ok(err ? null : String(stdout)));
});

/** `{ commit, dirty }`: the full sha of HEAD, as the original app records it (or null), and true/false for changes in the working tree (or null). */
export async function gitState({ cwd = process.cwd(), timeoutMs = 2000 } = {}) {
    const sha = await run(['rev-parse', 'HEAD'], { cwd, timeoutMs });
    const commit = sha && /^[0-9a-f]{40,64}$/.test(sha.trim()) ? sha.trim() : null;
    if (!commit) return { commit: null, dirty: null };
    const status = await run(['status', '--porcelain'], { cwd, timeoutMs });
    return { commit, dirty: status === null ? null : status.trim().length > 0 };
}
