// The note box has the keyboard and the mouse while it is open, and gives them back when it closes. The fixture's
// own listeners (a capture-phase key listener on window in a classic script ahead of the game's module, and a
// bubble-phase mousedown on the document) count what reaches the game.
import { test, expect } from '@playwright/test';
import { startGame } from './game.js';

let game;
test.beforeAll(async () => { game = await startGame(); });
test.afterAll(async () => { await game?.close(); });

const box = (page) => page.locator('dialog.dn-box');
const state = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.game)));

async function open(page) {
    await page.goto(game.url);
    await page.waitForFunction(() => window.game?.ready && window.__devnotes_widget__ && window.game.frames > 2);
}

test('Alt+N opens the box; typed keys go into it and not to the game; Esc gives them back', async ({ page }) => {
    await open(page);
    await page.keyboard.press('KeyQ');
    expect((await state(page)).keydowns).toBe(1);

    await page.keyboard.press('Alt+KeyN');
    await expect(box(page)).toBeVisible();
    await expect(page.locator('#dn-text')).toBeFocused();
    const opened = await state(page);
    expect(opened.opened).toBe(1);
    // Q and then Alt reached the game (Alt on its own is not the shortcut); the N with it did not.
    expect(opened.keydowns).toBe(2);

    await page.keyboard.type('wasd jump');
    await expect(page.locator('#dn-text')).toHaveValue('wasd jump');
    const typed = await state(page);
    expect(typed.keydowns).toBe(opened.keydowns);
    expect(typed.keys.KeyW).not.toBe(true);

    await page.keyboard.press('Escape');
    await expect(box(page)).toBeHidden();
    expect((await state(page)).closed).toBe(1);
    await page.keyboard.press('KeyE');
    const after = await state(page);
    expect(after.keydowns).toBe(opened.keydowns + 1);
    expect(after.keys.KeyE).toBe(false);
});

test('a key held down before the box opened is seen coming up', async ({ page }) => {
    await open(page);
    await page.keyboard.down('KeyW');
    expect((await state(page)).keys.KeyW).toBe(true);
    await page.keyboard.press('Alt+KeyN');
    await expect(box(page)).toBeVisible();
    await page.keyboard.up('KeyW');
    await page.keyboard.press('Escape');
    await expect(box(page)).toBeHidden();
    expect((await state(page)).keys.KeyW).toBe(false);
});

test('a click or a wheel in the box does not reach the game\'s document listeners', async ({ page }) => {
    await open(page);
    await page.mouse.click(400, 300);
    await page.mouse.wheel(0, 100);
    await expect.poll(async () => (await state(page)).wheels).toBe(1);
    expect((await state(page)).mousedowns).toBe(1);

    await page.keyboard.press('Alt+KeyN');
    await expect(box(page)).toBeVisible();
    await page.locator('#dn-text').click();
    await page.locator('#dn-text').hover();
    await page.mouse.wheel(0, 100);
    await page.getByRole('button', { name: 'Cancel' }).hover();
    await page.mouse.wheel(0, -100);
    // Give a wheel event that did escape the time to arrive before counting.
    await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    expect((await state(page)).mousedowns).toBe(1);
    expect((await state(page)).wheels).toBe(1);

    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(box(page)).toBeHidden();
    await page.mouse.click(400, 300);
    expect((await state(page)).mousedowns).toBe(2);
});

test('the Note button opens the box too', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'Note' }).click();
    await expect(box(page)).toBeVisible();
    // The click on the button was the widget's, not the game's.
    expect((await state(page)).mousedowns).toBe(0);
});
