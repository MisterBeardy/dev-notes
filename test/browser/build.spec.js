// Out of production: the fixture game built with `vite build` (and with `--mode development`, which is still a
// build) carries no sign of the widget, passes `npx --no -- dev-notes check-build dist`, and `vite preview` of it has
// no note endpoint. No browser page is needed; these run with the suite because they build the same fixture.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { buildGame } from './game.js';
import { findMarkers } from '../../src/core/markers.js';

async function files(dir, rel = '') {
    const out = [];
    for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
        const p = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) out.push(...await files(dir, p)); else out.push(p);
    }
    return out;
}

for (const mode of ['production', 'development']) {
    test(`vite build (mode ${mode}) has no markers, passes check-build, and preview has no endpoint`, async ({ request }) => {
        const built = await buildGame({ mode });
        try {
            const names = await files(built.dist);
            expect(names).toContain('index.html');
            for (const n of names) expect(findMarkers(await readFile(join(built.dist, n), 'utf8')), n).toEqual([]);
            const html = await readFile(join(built.dist, 'index.html'), 'utf8');
            expect(html).not.toContain('__devnotes');
            expect(html).toContain('window.game');

            const r = spawnSync('npx', ['--no', '--', 'dev-notes', 'check-build', 'dist'], { cwd: built.root, encoding: 'utf8', shell: process.platform === 'win32' });
            expect(r.status, r.stderr).toBe(0);
            expect(r.stdout).toMatch(/no sign of the dev-notes widget/);

            const server = await built.preview();
            try {
                const post = await request.post(`${server.url}__devnotes/note`, {
                    headers: { 'X-Dev-Notes': '1', Origin: server.url.slice(0, -1) },
                    multipart: { note: 'should not be kept' },
                });
                expect(post.status()).toBe(404);
                for (const path of ['__devnotes/widget.js', '__devnotes/keys.js']) {
                    const get = await request.get(`${server.url}${path}`);
                    expect(await get.text(), path).not.toMatch(/__devnotes_widget__|__devnotes_keys__/);
                }
            } finally {
                await server.close();
            }
        } finally {
            await built.cleanup();
        }
    });
}
