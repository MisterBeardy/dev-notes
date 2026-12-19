// The picture: a note sent from the fixture game is kept as a PNG and a JSON in the notes folder, and the PNG shows
// the 3D scene where the canvas is, the page around it, and the HUD over it. Colours are sampled as 5x5 averages with
// a tolerance (SwiftShader and the PNG round trip are close, not exact).
//
// Runs in Chromium, Firefox and WebKit (playwright.config.js).
//
// Window 800x600. The canvas is 400x300 at (200, 150), so the window's centre is the cube's; the HUD is 150x40 at
// (20, 20); a magenta box (60x50 at (520, 380)) sits over the canvas's lower right corner, above it; the page is
// sand-coloured.
import { test, expect } from '@playwright/test';
import { startGame, readNotes, sample, near, needWebGL, COLOURS } from './game.js';

const NOT_ATTACHED = 'WebGL canvas not attached: drawn blank';

let game;
test.beforeAll(async () => { game = await startGame(); });
test.afterAll(async () => { await game?.close(); });
test.beforeEach(async ({ page, browserName }) => { await needWebGL(test, page, browserName); });

/** Open the game at `query`, write `text` and send it; resolves with the new note `{ name, doc, png }`. */
async function sendNote(page, query, text) {
    const before = (await readNotes(game.notesDir)).length;
    await page.goto(`${game.url}${query}`);
    await page.waitForFunction(() => window.game?.ready && window.__devnotes_widget__ && window.game.frames > 2);
    await page.keyboard.press('Alt+KeyN');
    await expect(page.locator('dialog.dn-box')).toBeVisible();
    await page.locator('#dn-text').fill(text);
    await page.keyboard.press('Enter');
    await expect(page.locator('dialog.dn-box')).toBeHidden();
    await expect(page.getByText('Note kept.')).toBeVisible();
    let notes = [];
    await expect.poll(async () => (notes = await readNotes(game.notesDir)).length).toBe(before + 1);
    return notes.at(-1);
}

const expectColour = (png, x, y, want, what) => {
    const got = sample(png, x, y);
    expect(near(got, want), `${what} at (${x}, ${y}): got rgba(${got.join(', ')}), want rgb(${want.join(', ')})`).toBe(true);
};

test('a note keeps a PNG and a JSON; the picture has the scene, the page and the HUD', async ({ page }) => {
    const { name, doc, png } = await sendNote(page, '', 'The cube clips through the wall here');
    expect(name).toMatch(/^\d{8}-\d{6}-\d{3}-the-cube-clips-through-the-wall-here$/);
    expect(doc.note).toBe('The cube clips through the wall here');
    expect(doc.screenshot).toBe(`${name}.png`);
    expect(doc.screenshotError).toBeNull();
    expect(doc.capture).toEqual({ dom: true, webgl: 1, method: 'swap' });
    expect(doc.extra).toMatchObject({ level: 3, seed: 'fixture' });
    expect(doc.window).toMatchObject({ width: 800, height: 600, dpr: 1 });
    expect(doc.schema).toBe(1);
    expect([png.width, png.height]).toEqual([800, 600]);
    expectColour(png, 400, 300, COLOURS.red, 'the cube');
    expectColour(png, 215, 165, COLOURS.blue, 'the clear colour');
    expectColour(png, 10, 590, COLOURS.sand, 'the page');
    expectColour(png, 790, 10, COLOURS.sand, 'the page');
    expectColour(png, 30, 25, COLOURS.hud, 'the HUD');
    // A box above the canvas comes out over the 3D copy, not under it.
    expectColour(png, 550, 405, COLOURS.over, 'the box over the canvas');
    // The canvas was never seen at any other size, 0x0 included, by the game's loop or its ResizeObserver.
    expect(await page.evaluate(() => window.game.sizes)).toEqual(['400x300']);
});

test('a full-window dark layer behind the canvas: the scene still shows over it', async ({ page }) => {
    const { doc, png } = await sendNote(page, '?dark=1', 'dark room');
    expect(doc.capture.webgl).toBe(1);
    expectColour(png, 400, 300, COLOURS.red, 'the cube');
    expectColour(png, 215, 165, COLOURS.blue, 'the clear colour');
    expectColour(png, 10, 590, COLOURS.dark, 'the dark layer');
    expectColour(png, 550, 405, COLOURS.over, 'the box over the canvas');
    expectColour(png, 30, 25, COLOURS.hud, 'the HUD');
});

test('a canvas laid out by its id (#game { position: fixed }) is drawn where the page puts it', async ({ page }) => {
    const { doc, png } = await sendNote(page, '?fixed=1', 'fixed canvas');
    expect(doc.capture.webgl).toBe(1);
    // #game: 240x180 at (40, 360).
    expectColour(png, 160, 450, COLOURS.red, 'the cube');
    expectColour(png, 48, 368, COLOURS.blue, 'the clear colour');
    expectColour(png, 400, 300, COLOURS.sand, 'the page where the canvas is not');
    expect(await page.evaluate(() => [window.game.sizes, document.querySelectorAll('#game').length, document.querySelectorAll('canvas').length]))
        .toEqual([['240x180'], 1, 1]);
});

test('an EffectComposer drawn through attach({ render })', async ({ page }) => {
    const { doc, png } = await sendNote(page, '?composer=1', 'post pass');
    expect(doc.capture.webgl).toBe(1);
    // The fixture's last pass turns red into green: the picture came from the composer, not renderer.render.
    expectColour(png, 400, 300, COLOURS.green, 'the cube after the pass');
    expectColour(png, 215, 165, COLOURS.blue, 'the clear colour');
});

test('no attach(): the canvas comes out blank, and the note says why', async ({ page }) => {
    const { doc, png } = await sendNote(page, '?attach=0', 'not attached');
    expect(doc.capture).toEqual({ dom: true, webgl: 0, method: 'dom' });
    expect(doc.screenshotError).toBe(NOT_ATTACHED);
    const centre = sample(png, 400, 300);
    expect(near(centre, COLOURS.red), `the cube should not be drawn: rgba(${centre.join(', ')})`).toBe(false);
    expect(near(sample(png, 215, 165), COLOURS.blue)).toBe(false);
    expectColour(png, 30, 25, COLOURS.hud, 'the HUD');
    expectColour(png, 10, 590, COLOURS.sand, 'the page');
});

test.describe('at a pixel ratio of 2', () => {
    test.use({ deviceScaleFactor: 2 });
    test('the picture is twice the window, the scene in its place', async ({ page }) => {
        const { doc, png } = await sendNote(page, '', 'retina');
        expect(doc.window.dpr).toBe(2);
        expect([png.width, png.height]).toEqual([1600, 1200]);
        expectColour(png, 400, 300, COLOURS.red, 'the cube');
        expectColour(png, 215, 165, COLOURS.blue, 'the clear colour');
        expectColour(png, 10, 590, COLOURS.sand, 'the page');
        expectColour(png, 30, 25, COLOURS.hud, 'the HUD');
        expectColour(png, 550, 405, COLOURS.over, 'the box over the canvas');
        expect(await page.evaluate(() => window.game.sizes)).toEqual(['400x300']);
    });
});
