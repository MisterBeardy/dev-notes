// `@misterbeardy/dev-notes/widget` on a page with no Vite, under a strict Content-Security-Policy (no inline script
// or style; pictures from data: and blob:), mounted in code with an endpoint of its own, and notes taken by the
// fetch-style handler (plain-server.js). Runs in Chromium, Firefox and WebKit; only the tests that check the 3D scene
// in the picture need WebGL (and skip, saying why, without it).
import { test, expect } from '@playwright/test';
import { startPlain } from './plain-server.js';
import { readNotes, sample, near, needWebGL, COLOURS } from './game.js';

let site;
test.beforeAll(async () => { site = await startPlain(); });
test.afterAll(async () => { await site?.close(); });

async function open(page, query = '') {
    const console = [];
    page.on('console', (m) => { if (m.type() === 'error') console.push(m.text()); });
    await page.goto(`${site.url}${query}`);
    await page.waitForFunction(() => window.game?.ready && window.__devnotes_widget__);
    return console;
}

async function sendFromBox(page, text) {
    await expect(page.locator('dialog.dn-box')).toBeVisible();
    await page.locator('#dn-text').fill(text);
    await page.keyboard.press('Enter');
}

test.describe('the picture and the note, under a strict CSP', () => {
    test.beforeEach(async ({ page, browserName }) => { await needWebGL(test, page, browserName); });

    test('Alt+N, send: the note is kept with the page commit, the picture has the scene and the HUD, nothing refused', async ({ page }) => {
        const errors = await open(page, '?keys=1');
        const before = (await readNotes(site.notesDir)).length;
        await page.keyboard.press('Alt+KeyN');
        // The look came from the adopted stylesheet (no <style> element was needed), so the box is styled.
        await expect(page.locator('dialog.dn-box')).toHaveCSS('background-color', 'rgb(29, 31, 36)');
        await sendFromBox(page, 'The cube clips the HUD here');
        await expect(page.getByText('Note kept.')).toBeVisible();
        let notes = [];
        await expect.poll(async () => (notes = await readNotes(site.notesDir)).length).toBe(before + 1);
        const { doc, png } = notes.at(-1);
        expect(doc.note).toBe('The cube clips the HUD here');
        expect(doc.pageCommit).toBe('abc1234');
        expect(doc.extra).toEqual({ page: 'plain' });
        expect(doc.capture).toEqual({ dom: true, webgl: 1, method: 'swap' });
        expect(doc.screenshotError).toBeNull();
        expectNear(sample(png, 400, 300), COLOURS.red, 'the cube');
        expectNear(sample(png, 215, 165), COLOURS.blue, 'the clear colour');
        expectNear(sample(png, 30, 25), COLOURS.hud, 'the HUD');
        expectNear(sample(png, 10, 590), COLOURS.sand, 'the page');
        expect(await page.evaluate(() => window.game.violations)).toEqual([]);
        expect(errors.filter((e) => /Content Security Policy|Content-Security-Policy|CSP/i.test(e))).toEqual([]);
        expect(await page.locator('style[data-dev-notes]').count()).toBe(0);
    });
});

function expectNear(got, want, what) {
    expect(near(got, want), `${what}: got rgba(${got.join(', ')}), want rgb(${want.join(', ')})`).toBe(true);
}

// These need no WebGL: the page runs without its scene where there is none (window.game.gl false).
test.describe('the keyboard and the options', () => {

    test('with the key listener script first, the game\'s early capture listener never sees Alt+N or the typing', async ({ page }) => {
        await open(page, '?keys=1');
        await page.keyboard.press('Alt+KeyN');
        await expect(page.locator('dialog.dn-box')).toBeVisible();
        await page.keyboard.type('wasd');
        await page.keyboard.press('Escape');
        await expect(page.locator('dialog.dn-box')).toBeHidden();
        // Alt itself goes down before N, as a key of its own, and the game sees it; nothing after it.
        expect(await page.evaluate(() => window.game.keydowns)).toEqual(['AltLeft']);
    });
    test('without it (mount() alone), the box still opens, but a listener the game added first sees the keys (the documented loss)', async ({ page }) => {
        await open(page);
        await page.keyboard.press('Alt+KeyN');
        await expect(page.locator('dialog.dn-box')).toBeVisible();
        await page.keyboard.type('w');
        await page.keyboard.press('Escape');
        await expect(page.locator('dialog.dn-box')).toBeHidden();
        const seen = await page.evaluate(() => window.game.keydowns);
        expect(seen).toContain('KeyN');
        expect(seen).toContain('KeyW');
    });
    test('shortcut: false leaves only the button; a function of its own opens it', async ({ page }) => {
        await open(page, '?shortcut=off');
        await page.keyboard.press('Alt+KeyN');
        await page.waitForTimeout(300);
        await expect(page.locator('dialog.dn-box')).toBeHidden();
        await expect(page.locator('.dn-dock .dn-btn')).not.toHaveAttribute('aria-keyshortcuts', /./);
        await page.locator('.dn-dock .dn-btn').click();
        await expect(page.locator('dialog.dn-box')).toBeVisible();
        await page.keyboard.press('Escape');

        await open(page, '?shortcut=f2&keys=1');
        await page.keyboard.press('Alt+KeyN');
        await page.waitForTimeout(300);
        await expect(page.locator('dialog.dn-box')).toBeHidden();
        await page.keyboard.press('F2');
        await expect(page.locator('dialog.dn-box')).toBeVisible();
    });
    test('the app\'s authorize() refuses a note without its header, and the box says so and keeps the text', async ({ page }) => {
        await open(page, '?csrf=0');
        const before = (await readNotes(site.notesDir)).length;
        await page.keyboard.press('Alt+KeyN');
        await sendFromBox(page, 'should be refused');
        await expect(page.locator('.dn-error')).toHaveText('The server did not let that note in.');
        await expect(page.locator('#dn-text')).toHaveValue('should be refused');
        expect((await readNotes(site.notesDir)).length).toBe(before);
    });
    for (const status of ['302', '307']) {
        test(`an endpoint that answers ${status} to a login page (signed out): not followed, the box says so and keeps the text`, async ({ page }) => {
            await open(page, `?endpoint=${status}`);
            const before = (await readNotes(site.notesDir)).length;
            site.loginHits.length = 0;
            await page.keyboard.press('Alt+KeyN');
            await sendFromBox(page, 'signed out by now');
            await expect(page.locator('.dn-error')).toHaveText('The note was not kept: you may be signed out. Sign in again, then send it.');
            await expect(page.locator('#dn-text')).toHaveValue('signed out by now');
            await expect(page.locator('dialog.dn-box')).toBeVisible();
            // The redirect was never followed, so the login page never got the note (a 307 would have posted it again).
            expect(site.loginHits).toEqual([]);
            expect((await readNotes(site.notesDir)).length).toBe(before);
        });
    }
    test('unmount() takes every part away; Alt+N then reaches the page, and a later mount does not open the box', async ({ page }) => {
        await open(page, '?keys=1');
        const parts = () => page.evaluate(() => [
            document.querySelectorAll('[data-dev-notes]').length, document.adoptedStyleSheets.length, !!window.__devnotes_widget__,
        ]);
        const mounted = await parts();
        await page.evaluate(() => window.unmountNotes());
        expect(await parts()).toEqual([0, mounted[1] - 1, false]);
        await page.evaluate(() => { window.game.keydowns = []; });
        await page.keyboard.press('Alt+KeyN');
        expect(await page.evaluate(() => window.game.keydowns)).toContain('KeyN');
        await page.evaluate(() => window.mountNotes());
        expect(await parts()).toEqual(mounted);
        await page.waitForTimeout(300);
        await expect(page.locator('dialog.dn-box')).toBeHidden();
    });
    test('unmounted and mounted again while a picture is being drawn: the old one finishes quietly, and the keys still work', async ({ page }) => {
        await open(page, '?keys=1');
        // open() runs up to its first await (the picture) and returns; the unmount and the mount land in that window.
        await page.evaluate(() => {
            window.devNotesApi.open();
            window.unmountNotes();
            window.mountNotes();
        });
        // Long enough for the first widget's picture to finish.
        await page.waitForTimeout(1500);
        await expect(page.locator('dialog.dn-box')).toHaveCount(1);
        await expect(page.locator('dialog.dn-box')).toBeHidden();
        await page.evaluate(() => { window.game.keydowns = []; });
        await page.keyboard.press('KeyW');
        expect(await page.evaluate(() => window.game.keydowns)).toEqual(['KeyW']);
        await page.keyboard.press('Alt+KeyN');
        await expect(page.locator('dialog.dn-box')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('dialog.dn-box')).toBeHidden();
        await page.keyboard.press('KeyD');
        expect(await page.evaluate(() => window.game.keydowns)).toEqual(['KeyW', 'AltLeft', 'KeyD']);
    });
    test('a remount (React StrictMode does one) keeps what was attached: the scene is still in the picture', async ({ page, browserName }) => {
        await needWebGL(test, page, browserName);
        await open(page);
        await page.evaluate(() => { window.unmountNotes(); window.mountNotes(); });
        const before = (await readNotes(site.notesDir)).length;
        await page.keyboard.press('Alt+KeyN');
        await sendFromBox(page, 'after a remount');
        let notes = [];
        await expect.poll(async () => (notes = await readNotes(site.notesDir)).length).toBe(before + 1);
        const { doc, png } = notes.at(-1);
        expect(doc.capture).toEqual({ dom: true, webgl: 1, method: 'swap' });
        expect(doc.extra).toEqual({ page: 'plain' });
        expectNear(sample(png, 400, 300), COLOURS.red, 'the cube');
    });
});

// A page under a policy like a Next.js app's: `script-src 'nonce-x' 'strict-dynamic'; frame-src 'none'; img-src 'self'
// data: blob:`, the widget loaded by a dynamic import() from the one nonce'd module script. No WebGL needed: the page
// has no scene, and the picture is of the page itself.
test.describe("under a Next.js-like policy (a nonce, 'strict-dynamic', frame-src 'none')", () => {
    test('the widget loads through the dynamic import, the picture is still taken, and nothing is refused', async ({ page }) => {
        const errors = [];
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        const response = await page.goto(`${site.url}next`);
        expect(response.headers()['content-security-policy']).toBe("script-src 'nonce-x' 'strict-dynamic'; frame-src 'none'; img-src 'self' data: blob:");
        await page.waitForFunction(() => window.page?.ready && window.__devnotes_widget__);
        const before = (await readNotes(site.notesDir)).length;
        await page.keyboard.press('Alt+KeyN');
        await expect(page.locator('dialog.dn-box')).toBeVisible();
        await expect(page.locator('dialog.dn-box img.dn-thumb')).toBeVisible();
        await sendFromBox(page, 'under a nonce policy');
        await expect(page.getByText('Note kept.')).toBeVisible();
        let notes = [];
        await expect.poll(async () => (notes = await readNotes(site.notesDir)).length).toBe(before + 1);
        const { doc, png } = notes.at(-1);
        expect(doc.note).toBe('under a nonce policy');
        expect(doc.pageCommit).toBe('next123');
        expect(doc.screenshotError).toBeNull();
        expect(doc.capture).toEqual({ dom: true, webgl: 0, method: expect.any(String) });
        expect(png).not.toBeNull();
        expectNear(sample(png, 26, 26), COLOURS.hud, 'the panel');
        expectNear(sample(png, 600, 400), COLOURS.sand, 'the page');
        // The capture's hidden srcdoc frame was made (and taken away again) under frame-src 'none'.
        expect(await page.evaluate(() => window.page.sandboxes)).toBeGreaterThanOrEqual(1);
        expect(await page.locator('iframe[id^="__SANDBOX__"]').count()).toBe(0);
        expect(await page.evaluate(() => window.page.violations)).toEqual([]);
        expect(errors.filter((e) => /Content Security Policy|Content-Security-Policy|CSP|frame/i.test(e))).toEqual([]);
        // The listener does see this policy refuse a frame, so the empty list above means nothing was refused.
        await page.evaluate(() => { const f = document.createElement('iframe'); f.src = '/login'; document.body.append(f); });
        await expect.poll(() => page.evaluate(() => window.page.violations.join(' '))).toMatch(/frame-src|child-src/);
    });
});
