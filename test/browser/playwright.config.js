// The browser suite: `npm run test:browser`. Each spec file starts its own server (test/browser/game.js for `vite`,
// test/browser/plain-server.js for a page with no Vite), so the files run one at a time.
//
// - chromium: every spec, drawing WebGL in software (SwiftShader), so it runs the same on a laptop and on a CI runner
//   with no GPU.
// - firefox and webkit: the picture (capture.spec.js) and the widget mounted with no Vite (mount.spec.js). Where a
//   browser has no WebGL headless on the machine, only the tests that check the 3D scene are skipped, and the log
//   says why; no assertion is loosened for them.
//
// `npx --no -- playwright install chromium firefox webkit` once (CI adds --with-deps).
import { defineConfig } from '@playwright/test';

const PICTURE = ['capture.spec.js', 'mount.spec.js'];

export default defineConfig({
    testDir: '.',
    testMatch: '*.spec.js',
    fullyParallel: false,
    workers: 1,
    retries: process.env.CI ? 1 : 0,
    timeout: 60_000,
    reporter: process.env.CI ? [['list'], ['github']] : 'list',
    outputDir: '../../test-results',
    use: {
        viewport: { width: 800, height: 600 },
    },
    projects: [
        {
            name: 'chromium',
            use: { browserName: 'chromium', launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } },
        },
        // webgl.force-enabled: Firefox's GPU blocklist can turn WebGL off on a machine with only software GL (a CI
        // runner); this asks it to draw anyway, in software.
        { name: 'firefox', testMatch: PICTURE, use: { browserName: 'firefox', launchOptions: { firefoxUserPrefs: { 'webgl.force-enabled': true } } } },
        { name: 'webkit', testMatch: PICTURE, use: { browserName: 'webkit' } },
    ],
});
