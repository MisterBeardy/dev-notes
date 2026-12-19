// A page with no Vite and a strict Content-Security-Policy (plain-server.js): Three.js from its own files, the widget
// from @misterbeardy/dev-notes/widget (served as /widget.js), mounted the way a Next.js client component would, in
// code, with an endpoint of its own. Without WebGL (some headless browsers) it runs without its scene, so the
// keyboard and mount tests still run there; `window.game.gl` says which.
//
//   ?keys=1        the key listener script went first in <head>
//   ?shortcut=off  mount({ shortcut: false }); ?shortcut=f2: mount({ shortcut: (e) => e.code === 'F2' })
//   ?csrf=0        the page sends no X-CSRF header, so the app's authorize() refuses the note
//   ?button=0      no corner button
//   ?placeholder=, ?accent=, ?accentText=, ?corner=, ?toast=: passed to mount() as they are
//   ?endpoint=302  notes go to an endpoint that redirects to /login, as an app does for a signed-out session (or 307)
import * as THREE from '/three/three.module.js';
import { mount } from '/widget.js';

const q = new URLSearchParams(location.search);

let renderer = null;
try { renderer = new THREE.WebGLRenderer({ antialias: false }); } catch { renderer = null; }
window.game.gl = !!renderer;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 4 / 3, 0.1, 100);
camera.position.z = 3;
if (renderer) {
    renderer.setClearColor(0x0000ff, 1);
    const canvas = renderer.domElement;
    canvas.className = 'scene';
    document.body.append(canvas);
    renderer.setSize(400, 300, false);
    const cube = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xff0000 }));
    cube.rotation.x = 0.3;
    scene.add(cube);
    renderer.setAnimationLoop(() => { cube.rotation.y += 0.01; renderer.render(scene, camera); });
}

const shortcut = q.get('shortcut') === 'off' ? false : q.get('shortcut') === 'f2' ? (e) => e.code === 'F2' : undefined;
const start = () => mount({
    endpoint: q.get('endpoint') ? `/api/dev-notes-${q.get('endpoint')}` : '/api/dev-notes',
    commit: 'abc1234',
    button: q.get('button') !== '0',
    shortcut,
    headers: q.get('csrf') === '0' ? {} : { 'X-CSRF': 'tok' },
    ...Object.fromEntries(['placeholder', 'accent', 'accentText', 'corner', 'toast'].filter((k) => q.has(k)).map((k) => [k, q.get(k)])),
});
window.devNotesApi = start();
// Attached once. A remount (below) does not attach again: the widget keeps what was attached across unmount().
if (renderer) window.devNotesApi.attach({ renderer, scene, camera, extra: () => ({ page: 'plain' }) });
window.unmountNotes = () => window.devNotesApi.unmount();
window.mountNotes = () => { window.devNotesApi = start(); };
window.game.ready = true;
