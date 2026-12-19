// A page with no Vite, for mount.spec.js: a plain node:http server that sends a strict Content-Security-Policy, serves
// the fixture page (test/fixture/plain), Three.js from node_modules, the built widget (dist/widget.js) and, through
// handleKeysRequest, the key listener; and takes notes at /api/dev-notes through handleNoteRequest, the way a Next.js
// route handler would, with the caller's address from the socket and an authorize() that wants an X-CSRF header.
//
// Also:
// - /api/dev-notes-302 and /api/dev-notes-307 answer as an app does for a signed-out session: a redirect to /login,
//   which counts the requests it gets (`loginHits`), so a spec can see the widget never followed it.
// - /next serves a page under a policy like a Next.js app's (NEXT_CSP: a nonce, 'strict-dynamic', no frames), whose
//   one nonce'd module script loads the widget with a dynamic import() (test/fixture/plain/nextlike.js).
import http from 'node:http';
import { Readable } from 'node:stream';
import { readFile, mkdtemp, rm, realpath } from 'node:fs/promises';
import { join, normalize } from 'node:path';
import { tmpdir } from 'node:os';
import { REPO } from './game.js';
import { handleNoteRequest, handleKeysRequest } from '../../src/node/index.js';

const FIXTURE = join(REPO, 'test', 'fixture', 'plain');
const THREE = join(REPO, 'node_modules', 'three', 'build');

/** The policy: nothing inline, nothing from elsewhere; pictures from data: and blob: URLs (the widget's needs). */
export const CSP = [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: blob:", "connect-src 'self'",
    "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');

/** A policy as a Next.js app with a nonce sends it: only the nonce'd script, what it loads, and no frames. */
export const NONCE = 'x';
export const NEXT_CSP = `script-src 'nonce-${NONCE}' 'strict-dynamic'; frame-src 'none'; img-src 'self' data: blob:`;

const NEXT_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Next-like page</title>
  <link rel="stylesheet" href="/nextlike.css">
  <script type="module" nonce="${NONCE}" src="/nextlike.js"></script>
</head>
<body>
  <div id="panel">Panel</div>
</body>
</html>
`;

const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8' };

function page(keys) {
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  ${keys ? '<script src="/api/dev-notes/keys"></script>' : ''}
  <title>Plain page</title>
  <link rel="stylesheet" href="/page.css">
  <script src="/input.js"></script>
</head>
<body>
  <div id="hud">HUD</div>
  <script type="module" src="/page.js"></script>
</body>
</html>
`;
}

/** A node request as a web Request (what Next.js hands a route handler). */
function toRequest(req) {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Readable.toWeb(req);
    return new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body, duplex: 'half' });
}

async function sendResponse(res, response) {
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
}

export async function startPlain() {
    const notesDir = await realpath(await mkdtemp(join(tmpdir(), 'devnotes-plain-notes-')));
    const opts = (req) => ({
        dir: notesDir, env: {}, git: false, logger: { error() {} },
        remoteAddress: req.socket.remoteAddress,
        authorize: (request) => request.headers.get('x-csrf') === 'tok',
    });
    const site = { loginHits: [] };
    const server = http.createServer(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://x.invalid');
            if (url.pathname === '/api/dev-notes') return await sendResponse(res, await handleNoteRequest(toRequest(req), opts(req)));
            if (url.pathname === '/api/dev-notes/keys') return await sendResponse(res, await handleKeysRequest(toRequest(req), opts(req)));
            const redirect = url.pathname.match(/^\/api\/dev-notes-(302|307)$/);
            if (redirect) {
                res.writeHead(Number(redirect[1]), { Location: '/login', 'Cache-Control': 'no-store' });
                return res.end();
            }
            if (url.pathname === '/login') {
                site.loginHits.push(req.method);
                res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' });
                return res.end('<!doctype html><title>Sign in</title><p>Sign in</p>');
            }
            if (url.pathname === '/next') {
                res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Content-Security-Policy': NEXT_CSP, 'Cache-Control': 'no-store' });
                return res.end(NEXT_PAGE);
            }
            let file = null;
            if (url.pathname === '/') {
                res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' });
                return res.end(page(url.searchParams.get('keys') === '1'));
            }
            if (url.pathname === '/widget.js') file = join(REPO, 'dist', 'widget.js');
            else if (url.pathname.startsWith('/three/')) file = normalize(join(THREE, url.pathname.slice(7)));
            else if (/^\/[a-z]+\.(js|css)$/.test(url.pathname)) file = join(FIXTURE, url.pathname.slice(1));
            if (!file || !(file.startsWith(THREE) || file.startsWith(FIXTURE) || file === join(REPO, 'dist', 'widget.js'))) {
                res.writeHead(404); return res.end();
            }
            const body = await readFile(file);
            res.writeHead(200, { 'Content-Type': TYPES[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream', 'Cache-Control': 'no-store' });
            return res.end(body);
        } catch {
            if (!res.headersSent) res.writeHead(404);
            return res.end();
        }
    });
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    const { port } = server.address();
    return Object.assign(site, {
        url: `http://127.0.0.1:${port}/`,
        notesDir,
        async close() {
            await new Promise((ok) => server.close(ok));
            await rm(notesDir, { recursive: true, force: true });
        },
    });
}
