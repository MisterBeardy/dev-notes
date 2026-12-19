// The fixture game's module: a WebGLRenderer WITHOUT preserveDrawingBuffer (so a canvas read after the frame is
// blank), a red unlit cube on a blue clear colour, an animation loop, and attach() behind import.meta.env.DEV.
//
//   ?attach=0    no attach(): the widget cannot draw the scene
//   ?composer=1  drawn through an EffectComposer whose last pass swaps red into green; attach({ render })
//   ?dark=1      a full-window dark layer behind the canvas
//   ?fixed=1     the canvas has id="game", laid out by the page's `#game { position: fixed }` rule
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { attach } from '@misterbeardy/dev-notes/attach';

const q = new URLSearchParams(location.search);

if (q.get('dark') === '1') {
    document.body.classList.add('dark');
    document.body.prepend(Object.assign(document.createElement('div'), { className: 'backdrop' }));
}

const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setClearColor(0x0000ff, 1);
const canvas = renderer.domElement;
canvas.className = 'scene';
if (q.get('fixed') === '1') canvas.id = 'game';
document.body.append(canvas);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 4 / 3, 0.1, 100);
camera.position.z = 3;
const cube = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xff0000 }));
scene.add(cube);

let composer = null;
if (q.get('composer') === '1') {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    composer.addPass(new ShaderPass({
        uniforms: { tDiffuse: { value: null } },
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'uniform sampler2D tDiffuse; varying vec2 vUv; void main() { vec4 c = texture2D(tDiffuse, vUv); gl_FragColor = vec4(c.g, c.r, c.b, 1.0); }',
    }));
}

// Every laid-out size the canvas is seen at, 0x0 included, by the frame loop and by a ResizeObserver: the picture
// must never change it (a game that resizes to its canvas would call setSize(0, 0) if it collapsed).
const seen = (w, h) => { const s = `${w}x${h}`; if (!window.game.sizes.includes(s)) window.game.sizes.push(s); };
new ResizeObserver((entries) => {
    for (const e of entries) seen(Math.round(e.contentRect.width), Math.round(e.contentRect.height));
}).observe(canvas);

// Resize to the canvas's laid-out size each frame, as many games do.
function fit() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    seen(w, h);
    const size = renderer.getSize(new THREE.Vector2());
    if (w && h && (size.x !== w || size.y !== h)) {
        renderer.setSize(w, h, false);
        composer?.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
    }
    window.game.lastSize = [w, h];
}

const draw = () => (composer ? composer.render() : renderer.render(scene, camera));
renderer.setAnimationLoop(() => {
    fit();
    cube.rotation.y += 0.01;
    cube.rotation.x = 0.3;
    window.game.frames++;
    draw();
});

if (import.meta.env.DEV && q.get('attach') !== '0') {
    attach({
        renderer, scene, camera,
        render: composer ? draw : undefined,
        extra: () => ({ level: 3, seed: 'fixture', frames: window.game.frames }),
        onOpen: () => { window.game.opened++; },
        onClose: () => { window.game.closed++; },
    });
}
window.game.ready = true;
