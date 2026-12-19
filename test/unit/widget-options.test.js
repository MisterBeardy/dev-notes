// mount()'s options that can be checked without a page: the extra headers a page may add to the note request, the
// shortcut test, and the key listener following it. mount() itself, in a real browser: test/browser/mount.spec.js.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    extraHeaders, shortcutTest, mount, placeholderText, DEFAULT_PLACEHOLDER, cornerOf, CORNERS, toastPlace, colourValue,
} from '../../src/widget/index.js';
import { installKeys } from '../../src/widget/keys.js';
import { isNoteShortcut } from '../../src/core/rules.js';

describe('extraHeaders', () => {
    test('plain string headers are kept; the browser\'s and the widget\'s own never', () => {
        assert.deepEqual(extraHeaders({ 'X-CSRF': 'tok', 'x-app': 3, 'Content-Type': 'text/plain', 'X-Dev-Notes': '0', Cookie: 'a=b', Origin: 'http://evil.test', Host: 'x', 'content-length': '9' }),
            { 'X-CSRF': 'tok', 'x-app': '3' });
    });
    test('a Headers object or a Map works too', () => {
        assert.deepEqual(extraHeaders(new Headers({ 'x-csrf': 'tok' })), { 'x-csrf': 'tok' });
        assert.deepEqual(extraHeaders(new Map([['x-a', '1']])), { 'x-a': '1' });
    });
    test('names that are not tokens, values with line breaks, and non-strings are dropped', () => {
        assert.deepEqual(extraHeaders({ 'bad name': 'x', 'x-ok': 'y', 'x-nl': 'a\r\nInjected: 1', 'x-obj': { a: 1 }, 'x-fn': () => 1, 'x-null': null }), { 'x-ok': 'y' });
        assert.deepEqual(extraHeaders(null), {});
        assert.deepEqual(extraHeaders('x-a: 1'), {});
    });
});

describe('shortcutTest', () => {
    const altN = { code: 'KeyN', altKey: true };
    test('true or left out: Alt+N; false or null: never; a function: the page\'s', () => {
        assert.equal(shortcutTest(undefined, isNoteShortcut)(altN), true);
        assert.equal(shortcutTest(true, isNoteShortcut)(altN), true);
        assert.equal(shortcutTest(false, isNoteShortcut)(altN), false);
        assert.equal(shortcutTest(null, isNoteShortcut)(altN), false);
        const f2 = (e) => e.code === 'F2';
        assert.equal(shortcutTest(f2, isNoteShortcut), f2);
    });
    test('the key listener follows state.isShortcut, and a test that throws opens nothing', () => {
        const win = new EventTarget();
        const keys = installKeys(win);
        let opened = 0;
        keys.onShortcut = () => { opened++; };
        const press = (init) => {
            const e = new Event('keydown', { cancelable: true });
            Object.assign(e, { key: '', code: '', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, ...init });
            win.dispatchEvent(e);
            return e;
        };
        keys.isShortcut = (e) => e.code === 'F2';
        assert.equal(press({ code: 'KeyN', altKey: true }).defaultPrevented, false);
        assert.equal(press({ code: 'F2' }).defaultPrevented, true);
        keys.isShortcut = () => { throw new Error('boom'); };
        assert.equal(press({ code: 'F2' }).defaultPrevented, false);
        assert.equal(opened, 1);
        keys.remove();
    });
});

test('inert (after unmount): Alt+N reaches the page and nothing is remembered; a mount makes it live again', () => {
    const win = new EventTarget();
    const keys = installKeys(win);
    const seen = [];
    win.addEventListener('keydown', (e) => seen.push(e.code), true);
    const press = () => {
        const e = new Event('keydown', { cancelable: true });
        Object.assign(e, { code: 'KeyN', key: 'n', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false });
        win.dispatchEvent(e);
        return e;
    };
    keys.inert = true;
    assert.equal(press().defaultPrevented, false);
    assert.deepEqual(seen, ['KeyN']);
    assert.equal(keys.pending, false);
    keys.inert = false;
    assert.equal(press().defaultPrevented, true);
    assert.equal(keys.pending, true);
    keys.remove();
});

describe('the box\'s look', () => {
    test('placeholderText: the default when none is given, the page\'s own text, an empty string for none', () => {
        assert.equal(placeholderText(undefined), DEFAULT_PLACEHOLDER);
        assert.equal(placeholderText(42), DEFAULT_PLACEHOLDER);
        assert.equal(placeholderText('Which tile is wrong?'), 'Which tile is wrong?');
        assert.equal(placeholderText(''), '');
        assert.equal(placeholderText('  two\nlines\t '), 'two lines');
        assert.equal(placeholderText('x'.repeat(500)).length, 200);
        assert.doesNotMatch(DEFAULT_PLACEHOLDER, /cube|wall|game/i);
    });
    test('cornerOf and toastPlace: the known values, else where they were (bottom left) and the top of the window', () => {
        for (const c of CORNERS) assert.equal(cornerOf(c), c);
        assert.equal(cornerOf(undefined), 'bottom-left');
        assert.equal(cornerOf('middle'), 'bottom-left');
        assert.equal(toastPlace(undefined), 'top');
        assert.equal(toastPlace('top'), 'top');
        assert.equal(toastPlace('corner'), 'corner');
        assert.equal(toastPlace('left'), 'top');
    });
    test('colourValue: a colour the browser takes is kept; anything that could end the declaration is refused', () => {
        const yes = () => true;
        assert.equal(colourValue(' #2563eb ', yes), '#2563eb');
        assert.equal(colourValue('var(--brand)', yes), 'var(--brand)');
        assert.equal(colourValue('red; background: url(x)', yes), null);
        assert.equal(colourValue('red } .x {', yes), null);
        assert.equal(colourValue('</style>', yes), null);
        assert.equal(colourValue('red\\3b', yes), null);
        assert.equal(colourValue('', yes), null);
        assert.equal(colourValue('x'.repeat(101), yes), null);
        assert.equal(colourValue(0x2563eb, yes), null);
        assert.equal(colourValue('not-a-colour', (p, v) => v !== 'not-a-colour'), null);
        assert.equal(colourValue('red', () => { throw new Error('no'); }), null);
        // With no CSS.supports to ask (node), the text checks alone decide.
        assert.equal(colourValue('#123', null), '#123');
    });
});

test('mount() off a page says what it needs instead of failing somewhere inside', () => {
    assert.throws(() => mount({}), /needs a page with a <body>/);
});
