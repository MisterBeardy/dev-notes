// The rules a note follows: limits, names, the shortcut, and what is taken out of the page's address and errors.
// Most cases are ported from the original app's dev-notes tests, with its share pages given as options.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    stripAddress, cleanContext, cleanExtra, cleanCapture, pageContext, pageIds, isPng, isNoteShortcut, errorLine, pushError,
    makeRateLimit, scrubText, isSecretKey, noteBaseName, noteSlug, isNoteName, noteErrors, checkNoteFiles, summaryLine, markedDoc,
    MAX_ERRORS, MAX_SHOT_BYTES, MAX_BODY_BYTES, MAX_EXTRA_CHARS, MAX_SUMMARY_CHARS, SHOT_LIMIT_WORDS, DEV_NOTE_ERRORS,
} from '../../src/core/rules.js';

// The original app's own secret paths, as a project would pass them.
const APP = { secretPaths: ['/share', '/share-invoice'], secretQueryPaths: ['/account/in'] };

describe('what a note may say about the page', () => {
    test('a share token, a session and a sign-in link never leave the page', () => {
        assert.equal(stripAddress({ pathname: '/share/abcDEF123secret' }, APP).path, '/share/:token');
        assert.equal(stripAddress({ pathname: '/share-invoice/xyz' }, APP).path, '/share-invoice/:token');
        assert.equal(stripAddress({ pathname: '/account/in', search: '?t=abc123' }, APP).url, '/account/in?[removed]');
        assert.equal(stripAddress({ pathname: '/account/in/', search: '?t=abc123' }, APP).url, '/account/in/?[removed]');
        assert.equal(stripAddress({ pathname: '/x', search: '?s=0123456789abcdef01234567' }).query, '?s=%5Bremoved%5D');
        assert.equal(stripAddress({ pathname: '/x/0123456789abcdef01234567' }).path, '/x/:redacted');
        const q = stripAddress({ pathname: '/settings', search: '?section=system&token=abc&apiKey=k&view=low' });
        assert.equal(q.query, '?section=system&token=%5Bremoved%5D&apiKey=%5Bremoved%5D&view=low');
        assert.match(stripAddress({ pathname: '/x', hash: '#access_token=abc' }).hash, /removed/);
    });
    test('with no secret paths given, a path is only stripped of long random values', () => {
        assert.equal(stripAddress({ pathname: '/share/abc' }).path, '/share/abc');
        assert.equal(stripAddress({ pathname: '/account/in', search: '?t=abc' }).url, '/account/in?t=abc');
    });
    test('secret paths may be written with or without slashes; anything that is not a path prefix is ignored', () => {
        for (const p of ['share', '/share/', 'share/']) assert.equal(stripAddress({ pathname: '/share/x' }, { secretPaths: [p] }).path, '/share/:token', p);
        assert.equal(stripAddress({ pathname: '/share/x' }, { secretPaths: [/share/, 42, '', '/', 'a b'] }).path, '/share/x');
        // A prefix is matched literally, never as a pattern.
        assert.equal(stripAddress({ pathname: '/sXare/x' }, { secretPaths: ['/s.are'] }).path, '/sXare/x');
        assert.equal(stripAddress({ pathname: '/shared/x' }, { secretPaths: ['/share'] }).path, '/shared/x');
    });
    test('a record id stays (it is how the screen is opened again), a long random value does not', () => {
        const id = 'cmj3k2x9a0001abcd1234efgh'; // a cuid: 25 characters
        assert.equal(stripAddress({ pathname: `/levels/${id}` }).path, `/levels/${id}`);
        assert.equal(stripAddress({ pathname: `/x/${'a'.repeat(40)}` }).path, '/x/:redacted');
    });
    test('an address it cannot read is "/"', () => {
        assert.equal(stripAddress({ pathname: 'http://evil' }).path, '/');
        assert.equal(stripAddress({ pathname: '//evil.example/x' }).path, '/');
        assert.equal(stripAddress().url, '/');
    });
    test('cleanContext keeps known fields of known types and caps the errors', () => {
        const errors = Array.from({ length: 30 }, (_, i) => `e${i} ${'x'.repeat(900)}`);
        const c = cleanContext({
            path: '/levels', query: '?tab=a&session=s', width: '1440', height: 900, dpr: 2, theme: 'dark',
            errors: [...errors, 42, { x: 1 }], title: 'Game', pageCommit: 'abc123', screenshotError: null,
            user: 'mallory', commit: 'forged', capture: { dom: true, webgl: 1, method: 'swap' },
        });
        assert.equal(c.url, '/levels?tab=a&session=%5Bremoved%5D');
        assert.deepEqual(c.window, { width: 1440, height: 900, dpr: 2 });
        assert.equal(c.theme, 'dark');
        assert.equal(c.errors.length, MAX_ERRORS);
        assert.ok(c.errors.every((e) => typeof e === 'string' && e.length <= 500));
        assert.equal(c.pageCommit, 'abc123');
        assert.deepEqual(c.capture, { dom: true, webgl: 1, method: 'swap' });
        assert.deepEqual(c.ids, {});
        // Who wrote it and which build is serving never come from here.
        assert.equal('user' in c, false);
        assert.equal('commit' in c, false);
        assert.equal(cleanContext({ theme: 'neon' }).theme, null);
        assert.equal(cleanContext(null).url, '/');
        assert.equal(cleanContext([1, 2]).url, '/');
    });
    test('cleanContext takes the secret paths and the ids hook', () => {
        const c = cleanContext({ path: '/share/tok', errors: ['GET /share/tok2 failed'] }, { ...APP, ids: (p) => ({ page: p }) });
        assert.equal(c.path, '/share/:token');
        assert.deepEqual(c.errors, ['GET /share/:token failed']);
        assert.deepEqual(c.ids, { page: '/share/:token' });
    });
    test('pageContext strips the address in the browser too', () => {
        const c = pageContext({ loc: { pathname: '/share/tok', search: '?x=1', hash: '' }, width: 390, height: 844, dpr: 3, theme: 'light' }, APP);
        assert.equal(c.path, '/share/:token');
        assert.equal(c.query, '?x=1');
        assert.equal(c.capture, null);
    });
});

describe('the ids hook', () => {
    test('short string values under plain keys, at most 10; anything else gives {}', () => {
        assert.deepEqual(pageIds('/levels/7', (p) => ({ levelId: p.split('/')[2] })), { levelId: '7' });
        assert.deepEqual(pageIds('/x'), {});
        assert.deepEqual(pageIds('/x', () => { throw new Error('boom'); }), {});
        assert.deepEqual(pageIds('/x', () => [1]), {});
        assert.deepEqual(pageIds('/x', () => ({ n: 1, empty: '', long: 'x'.repeat(101), '../k': 'v', ok: 'v' })), { ok: 'v' });
        const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, 'v']));
        assert.equal(Object.keys(pageIds('/x', () => many)).length, 10);
    });
});

describe('capture', () => {
    test('known fields of known types, or null', () => {
        assert.deepEqual(cleanCapture({ dom: false, webgl: 2, method: 'dom-only' }), { dom: false, webgl: 2, method: 'dom-only' });
        assert.deepEqual(cleanCapture({ dom: 'yes', webgl: -1, method: 'Has Spaces' }), null);
        assert.deepEqual(cleanCapture({ webgl: 1.5, method: 'x'.repeat(41) }), null);
        assert.equal(cleanCapture(null), null);
        assert.equal(cleanCapture([]), null);
    });
});

describe('what the game adds (extra)', () => {
    test('plain JSON values are kept; secrets, functions and non-finite numbers are not', () => {
        const out = cleanExtra({ level: 3, seed: 'abc', fps: 59.9, paused: false, boss: null, apiKey: 'sk', f: () => 1, n: Infinity, pos: [1, 2, 3] });
        assert.deepEqual(out, { level: 3, seed: 'abc', fps: 59.9, paused: false, boss: null, apiKey: '[removed]', n: null, pos: [1, 2, 3] });
    });
    test('strings are scrubbed and capped, arrays capped, depth capped, cycles dropped', () => {
        const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
        const cyc = { name: 'x' }; cyc.self = cyc;
        const out = cleanExtra({ url: '/x?token=t', long: 'y '.repeat(450), list: Array.from({ length: 80 }, (_, i) => i), deep, cyc });
        assert.equal(out.url, '/x?token=[removed]');
        assert.equal(out.long.length, 500);
        assert.equal(out.list.length, 50);
        assert.deepEqual(out.deep, { a: { b: { c: { d: {} } } } });
        assert.deepEqual(out.cyc, { name: 'x' });
    });
    test('a key called __proto__ stays a key', () => {
        const out = cleanExtra(JSON.parse('{"__proto__": {"polluted": 1}, "ok": 1}'));
        assert.equal(Object.getPrototypeOf(out), Object.prototype);
        assert.equal(({}).polluted, undefined);
        assert.deepEqual(Object.keys(out).sort(), ['__proto__', 'ok']);
    });
    test('not an object, or over the cap as JSON: null', () => {
        assert.equal(cleanExtra(null), null);
        assert.equal(cleanExtra([1]), null);
        assert.equal(cleanExtra('x'), null);
        const big = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, 'z '.repeat(200)]));
        assert.ok(JSON.stringify(big).length > MAX_EXTRA_CHARS);
        assert.equal(cleanExtra(big), null);
    });
    test('at most 200 values in all', () => {
        const wide = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${i}`, i]));
        const out = cleanExtra(wide);
        assert.ok(Object.keys(out).length < 200);
    });
});

describe('the shortcut', () => {
    const k = (o) => ({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });
    test('Alt+N by the key position, so a Mac\'s "˜" still counts', () => {
        assert.equal(isNoteShortcut(k({ code: 'KeyN', key: '˜', altKey: true })), true);
        assert.equal(isNoteShortcut(k({ code: 'KeyN', key: 'n', altKey: true })), true);
    });
    test('F1 is not a shortcut here (a game may want it)', () => assert.equal(isNoteShortcut(k({ key: 'F1', code: 'F1' })), false));
    test('not N alone, and not with Ctrl, Cmd or Shift', () => {
        assert.equal(isNoteShortcut(k({ code: 'KeyN', key: 'n' })), false);
        assert.equal(isNoteShortcut(k({ code: 'KeyN', altKey: true, ctrlKey: true })), false);
        assert.equal(isNoteShortcut(k({ code: 'KeyN', altKey: true, metaKey: true })), false);
        assert.equal(isNoteShortcut(k({ code: 'KeyN', altKey: true, shiftKey: true })), false);
        assert.equal(isNoteShortcut(null), false);
    });
});

describe('console errors', () => {
    test('an Error is its name and message, no stack; anything else as text', () => {
        assert.equal(errorLine([new TypeError('x is undefined')]), 'TypeError: x is undefined');
        assert.equal(errorLine(['failed', { status: 500 }]), 'failed {"status":500}');
        assert.ok(errorLine(['y'.repeat(2000)]).length <= 500);
    });
    test('the last 20 are kept, newest last', () => {
        let list = [];
        for (let i = 0; i < 25; i++) list = pushError(list, `e${i}`);
        assert.equal(list.length, MAX_ERRORS);
        assert.equal(list[0], 'e5');
        assert.equal(list.at(-1), 'e24');
    });
});

describe('checks on the request', () => {
    test('the limits: 5 MB of picture, and a body with room for the rest', () => {
        assert.equal(MAX_SHOT_BYTES, 5 * 1024 * 1024);
        assert.equal(SHOT_LIMIT_WORDS, '5 MB');
        assert.equal(MAX_EXTRA_CHARS, 8192);
        assert.ok(MAX_BODY_BYTES > MAX_SHOT_BYTES && MAX_BODY_BYTES < MAX_SHOT_BYTES + 1024 * 1024);
    });
    test('isPng wants the signature and an IHDR chunk', () => {
        const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
        assert.equal(isPng(png), true);
        assert.equal(isPng(Buffer.from('GIF89a----------------------')), false);
        assert.equal(isPng(png.subarray(0, 12)), false);
        assert.equal(isPng(null), false);
    });
    test('the hourly brake', () => {
        const l = makeRateLimit({ max: 2, windowMs: 1000 });
        assert.equal(l.take(0), true);
        assert.equal(l.take(10), true);
        assert.equal(l.take(20), false);
        assert.equal(l.take(1001), true);
    });
    test('the refusals name the counts they were given', () => {
        assert.match(DEV_NOTE_ERRORS.folderFull, /^500 notes/);
        assert.match(DEV_NOTE_ERRORS.tooMany, /60 notes/);
        assert.match(noteErrors({ maxNotes: 7, perHour: 3 }).folderFull, /^7 notes/);
        assert.match(noteErrors({ maxNotes: 7, perHour: 3 }).tooMany, /3 notes/);
        for (const v of Object.values(DEV_NOTE_ERRORS)) assert.doesNotMatch(v, /sign in|wall display/i);
    });
});

describe('scrubbing free text', () => {
    test('error lines and the title lose tokens, secret query values and long random values', () => {
        assert.equal(scrubText('GET /share/abc123 failed', APP), 'GET /share/:token failed');
        assert.equal(scrubText('GET /share/abc123 failed'), 'GET /share/abc123 failed');
        assert.equal(scrubText('fetch /x?token=abc&view=low'), 'fetch /x?token=[removed]&view=low');
        assert.equal(scrubText(`id ${'a'.repeat(40)}`), 'id :redacted');
        assert.equal(scrubText('auth=Bearer123 done'), 'auth=[removed] done');
        assert.equal(scrubText('{"apiKey":"sk_x","view":"low"}'), '{"apiKey":"[removed]","view":"low"}');
        assert.equal(scrubText("{'sessionId': 'xyz', n: 1}"), "{'sessionId': \"[removed]\", n: 1}");
        assert.equal(scrubText('{"shareToken": "a\\"b"}'), '{"shareToken": "[removed]"}');
        assert.equal(scrubText('link /account/in?t=abc&x=1 broke', APP), 'link /account/in?[removed] broke');
        assert.equal(scrubText('invoice 0123456789abcdef01234567 gone'), 'invoice :redacted gone');
        assert.equal(scrubText('level cmj3k2x9a0001abcd1234efgh'), 'level cmj3k2x9a0001abcd1234efgh');
        const c = cleanContext({ errors: ['TypeError at /share-invoice/tok1'], title: 'Quote /share/tok2' }, APP);
        assert.deepEqual(c.errors, ['TypeError at /share-invoice/:token']);
        assert.equal(c.title, 'Quote /share/:token');
    });
});

describe('file names', () => {
    test('time in UTC to the millisecond, then a slug of the words; only such names are notes', () => {
        const d = new Date('2026-12-17T23:04:05.067Z');
        assert.equal(noteBaseName(d, 'Ça coûte TROP cher!'), '20261217-230405-067-ca-coute-trop-cher');
        assert.equal(noteBaseName(d, '', 2), '20261217-230405-067-note-2');
        assert.equal(noteSlug('../../etc/passwd'), 'etc-passwd');
        assert.ok(noteSlug('x'.repeat(100)).length <= 40);
        assert.equal(isNoteName('20261217-230405-067-a-b'), true);
        for (const bad of ['README', '../20261217-230405-067-a', '20261217-230405-067-A', '20261217-230405-a', null, `20261217-230405-067-${'a'.repeat(70)}`]) {
            assert.equal(isNoteName(bad), false, String(bad));
        }
    });
});

describe('which keys name a secret', () => {
    test('key and code only as whole words; a bare code only in an address', () => {
        for (const k of ['apiKey', 'api_key', 'x-api-key', 'key', 'KEY', 'shareToken', 'session_id', 'password']) assert.equal(isSecretKey(k), true, k);
        for (const k of ['keyboard', 'monkey', 'statusCode', 'errorCode', 'code', 'view', 'section']) assert.equal(isSecretKey(k), false, k);
        assert.equal(isSecretKey('code', { inAddress: true }), true);
        assert.equal(isSecretKey('statusCode', { inAddress: true }), false);
        assert.equal(scrubText('{"code":"P2002","meta":{}}'), '{"code":"P2002","meta":{}}');
        assert.equal(scrubText('statusCode=500 errorCode=E1 keyboard=1'), 'statusCode=500 errorCode=E1 keyboard=1');
        assert.equal(scrubText('apiKey=x api_key=y monkey=m'), 'apiKey=[removed] api_key=[removed] monkey=m');
        assert.equal(stripAddress({ pathname: '/cb', search: '?code=abc&statusCode=1&keyboard=2&apiKey=3' }).url,
            '/cb?code=%5Bremoved%5D&statusCode=1&keyboard=2&apiKey=%5Bremoved%5D');
    });

    test('a word run together with key is a key; English words ending in key are not', () => {
        for (const k of ['apikey', 'APIKEY', 'privatekey', 'PrivateKey', 'stripekey', 'x-apikey', 'passkey', 'signing_privatekey']) assert.equal(isSecretKey(k), true, k);
        for (const k of ['keyboard', 'Keyboard', 'monkey', 'turkey', 'hockey', 'whiskey', 'hotkey', 'monkeyCount', 'monkeys', 'hotkeys', 'keyboards']) assert.equal(isSecretKey(k), false, k);
        for (const k of ['apiKeys', 'privateKeys', 'api_keys', 'APIKEYS', 'keys']) assert.equal(isSecretKey(k), true, k);
        assert.equal(scrubText('{"apiKeys":["a","b"],"privateKeys":"x","hotkeys":"y"}'), '{"apiKeys":["a","b"],"privateKeys":"[removed]","hotkeys":"y"}');
        assert.equal(scrubText('apikey=abc APIKEY=def privatekey=ghi keyboard=us monkey=1'),
            'apikey=[removed] APIKEY=[removed] privatekey=[removed] keyboard=us monkey=1');
        assert.equal(scrubText('{"privatekey":"-----BEGIN","hotkey":"alt+n"}'), '{"privatekey":"[removed]","hotkey":"alt+n"}');
        assert.equal(stripAddress({ pathname: '/x', search: '?apikey=1&keyboard=2' }).url, '/x?apikey=%5Bremoved%5D&keyboard=2');
    });

    test('a code someone was sent is a secret, even short; a status or error code is not', () => {
        for (const k of ['reset_code', 'resetCode', 'resetcode', 'verification_code', 'verificationCode', 'verify-code', 'confirmCode', 'confirmation_code', 'otp_code', 'authCode', 'RESET_CODE',
            'mfaCode', 'mfa_code', '2faCode', '2fa_code', 'twoFactorCode', 'two_factor_code', 'twofactorcode', 'smsCode', 'SMSCode', 'loginCode', 'magicCode', 'magic_code',
            'pinCode', 'pin_code', 'passcode', 'securityCode', 'accessCode', 'access_code', 'codeVerifier', 'code_verifier']) assert.equal(isSecretKey(k), true, k);
        for (const k of ['statusCode', 'errorCode', 'status_code', 'error_code', 'code', 'zipCode', 'colorCode', 'codeName', 'resetAt', 'confirmed',
            'presetCode', 'preset_code', 'pinned', 'accessLevel', 'loginAt', 'keyboard', 'countryCode', 'barcode', 'qrCode', 'promoCode']) assert.equal(isSecretKey(k), false, k);
        assert.equal(scrubText('mfaCode=123456 twoFactorCode=99 codeVerifier=abc presetCode=P1 statusCode=500'),
            'mfaCode=[removed] twoFactorCode=[removed] codeVerifier=[removed] presetCode=P1 statusCode=500');
        assert.equal(scrubText('reset_code=4821 statusCode=500 errorCode=E1'), 'reset_code=[removed] statusCode=500 errorCode=E1');
        assert.equal(scrubText('{"verificationCode":"123456","statusCode":400}'), '{"verificationCode":"[removed]","statusCode":400}');
        assert.equal(stripAddress({ pathname: '/account/verify', search: '?verification_code=9911&view=1' }).url,
            '/account/verify?verification_code=%5Bremoved%5D&view=1');
    });
});

describe('a note read back, and a note handled', () => {
    const enc = (o) => new TextEncoder().encode(typeof o === 'string' ? o : JSON.stringify(o));
    const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...new Array(16).fill(1)]);
    test('checkNoteFiles: a whole JSON with a note, and a PNG when there is a picture', () => {
        assert.equal(checkNoteFiles({ json: enc({ note: 'x' }), png: PNG }), null);
        assert.equal(checkNoteFiles({ json: enc({ note: 'x' }), png: null }), null);
        assert.match(checkNoteFiles({ json: new Uint8Array(0) }), /empty/);
        assert.match(checkNoteFiles({ json: enc('{x') }), /could not be read/);
        assert.match(checkNoteFiles({ json: enc([]) }), /not a note/);
        assert.match(checkNoteFiles({ json: enc({ text: 'x' }) }), /no note/);
        assert.match(checkNoteFiles({ json: enc({ note: 'x' }), png: enc('GIF89a'.padEnd(30)) }), /not a PNG/);
    });
    test('one line, 1 to 300 characters', () => {
        assert.equal(summaryLine('  Fixed the\n wrap   on the total  '), 'Fixed the wrap on the total');
        assert.equal(summaryLine(''), null);
        assert.equal(summaryLine('   \n '), null);
        assert.equal(summaryLine('x'.repeat(MAX_SUMMARY_CHARS)).length, MAX_SUMMARY_CHARS);
        assert.equal(summaryLine('x'.repeat(MAX_SUMMARY_CHARS + 1)), null);
    });
    test('sets processed, summary and when; never twice unless asked', () => {
        const now = new Date('2026-12-18T01:02:03.000Z');
        const doc = markedDoc({ note: 'n', processed: false, summary: null, path: '/q' }, 'Fixed it', { now });
        assert.deepEqual(doc, { note: 'n', processed: true, summary: 'Fixed it', processedAt: '2026-12-18T01:02:03.000Z', path: '/q' });
        assert.throws(() => markedDoc(doc, 'again'), /already marked/);
        assert.equal(markedDoc(doc, 'again', { again: true }).summary, 'again');
        assert.throws(() => markedDoc({ note: 'n' }, ''), /one line/);
        assert.throws(() => markedDoc([], 'x'), /not a note/);
    });
});
