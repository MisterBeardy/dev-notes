// The browser suite: `npm run test:browser`. Chromium only, drawing WebGL in software (SwiftShader), so it runs the
// same on a laptop and on a CI runner with no GPU. Each spec file starts its own `vite` (test/browser/game.js), so the
// files run one at a time.
import { defineConfig } from '@playwright/test';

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
        browserName: 'chromium',
        viewport: { width: 800, height: 600 },
        launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
    },
});
