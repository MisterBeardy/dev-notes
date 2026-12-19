// The swap in capture.js (the 2D copy standing in for a WebGL canvas while the page is drawn), against a stand-in
// DOM with a one-rule stylesheet: the copy takes the canvas's id and attributes, the canvas keeps its size the whole
// time, and everything comes back, also when the swap throws part-way. The picture itself is round 3's browser suite.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { swapIn } from '../../src/widget/capture.js';

const parse = (text) => {
    const out = new Map();
    for (const d of String(text || '').split(';')) {
        const i = d.indexOf(':');
        if (i > 0) out.set(d.slice(0, i).trim(), d.slice(i + 1).replace(/!important/, '').trim());
    }
    return out;
};
const kebab = (k) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

class El {
    constructor(tag, attrs = {}) {
        this.tag = tag;
        this.attrs = new Map(Object.entries(attrs));
        this.parent = null;
        this.children = [];
        this.failBefore = false;
        const el = this;
        this.style = new Proxy({}, {
            get(_, k) {
                if (k === 'cssText') return el.getAttribute('style') ?? '';
                if (k === 'setProperty') {
                    return (name, v, prio) => {
                        const m = parse(el.getAttribute('style'));
                        m.set(name, prio ? `${v} !${prio}` : v);
                        el.setAttribute('style', [...m].map(([a, b]) => `${a}:${b}`).join(';'));
                    };
                }
                return parse(el.getAttribute('style')).get(kebab(String(k))) ?? '';
            },
            set(_, k, v) {
                if (k === 'cssText') { el.setAttribute('style', v); return true; }
                const m = parse(el.getAttribute('style'));
                m.set(kebab(String(k)), v);
                el.setAttribute('style', [...m].map(([a, b]) => `${a}:${b}`).join(';'));
                return true;
            },
        });
    }
    getAttributeNames() { return [...this.attrs.keys()]; }
    getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
    setAttribute(n, v) { this.attrs.set(n, String(v)); }
    removeAttribute(n) { this.attrs.delete(n); }
    append(...nodes) { for (const n of nodes) { n.parent = this; this.children.push(n); } }
    before(node) {
        if (this.failBefore) throw new Error('no room');
        node.remove();
        node.parent = this.parent;
        this.parent.children.splice(this.parent.children.indexOf(this), 0, node);
    }
    remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; } }
    get clientWidth() { const cs = computed(this); return parseFloat(cs.width) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight); }
    get clientHeight() { const cs = computed(this); return parseFloat(cs.height) + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom); }
}

// The page's stylesheet: `#game { width: 800px; height: 450px }`, `#pad` the same in border-box with 10px padding.
// Anything else is laid out at its width/height attributes (a canvas's own pixel size), and display:none is 0×0.
const SHEET = {
    '#game': { width: '800px', height: '450px' },
    '#pad': { width: '800px', height: '450px', padding: '10px', 'box-sizing': 'border-box' },
};
function computed(el) {
    const inline = parse(el.getAttribute('style'));
    const rule = SHEET[`#${el.getAttribute('id')}`] || {};
    const get = (k, d) => inline.get(k) ?? rule[k] ?? d;
    const none = get('display') === 'none';
    const pad = get('padding', '0px').split(/\s+/);
    const [pt, pr = pt, pb = pt, pl = pr] = pad;
    const cs = {
        width: none ? '0px' : get('width', `${el.getAttribute('width') || 0}px`),
        height: none ? '0px' : get('height', `${el.getAttribute('height') || 0}px`),
        boxSizing: get('box-sizing', 'content-box'),
        paddingTop: none ? '0px' : pt, paddingRight: none ? '0px' : pr, paddingBottom: none ? '0px' : pb, paddingLeft: none ? '0px' : pl,
        borderTopWidth: '0px', borderRightWidth: '0px', borderBottomWidth: '0px', borderLeftWidth: '0px',
        position: get('position', 'static'),
        visibility: get('visibility', 'visible'),
    };
    return cs;
}
// clientWidth/Height as a browser has them: a border-box width already includes the padding.
const clientSize = (el) => {
    const cs = computed(el);
    if (cs.boxSizing === 'border-box') return [parseFloat(cs.width), parseFloat(cs.height)];
    return [el.clientWidth, el.clientHeight];
};

function page(...canvases) {
    const body = new El('body');
    const hud = new El('div', { id: 'hud' });
    body.append(...canvases, hud);
    return { body, hud };
}
const glCanvas = (attrs) => new El('canvas', { width: '1600', height: '900', ...attrs });
const copyOf = (c) => new El('canvas', { width: c.getAttribute('width'), height: c.getAttribute('height') });

describe('the swap', () => {
    test('the copy takes the id and the attributes; the canvas keeps its size; all of it comes back', () => {
        const canvas = glCanvas({
            id: 'game', class: 'scene full', 'data-engine': 'three.js r170', 'aria-label': 'The game', tabindex: '0',
            onclick: 'go()', style: 'touch-action:none',
        });
        const { body, hud } = page(canvas);
        const copy = copyOf(canvas);
        const before = [canvas.clientWidth, canvas.clientHeight];
        assert.deepEqual(before, [800, 450]);

        const restore = swapIn([{ canvas, copy }], computed);
        // The copy: where the canvas was, with its id, class, data-, aria- and other attributes and inline style.
        assert.deepEqual(body.children, [copy, canvas, hud]);
        assert.equal(copy.getAttribute('id'), 'game');
        assert.equal(canvas.getAttribute('id'), null);
        for (const a of ['class', 'data-engine', 'aria-label', 'tabindex']) assert.equal(copy.getAttribute(a), canvas.getAttribute(a), a);
        assert.equal(copy.getAttribute('onclick'), null, 'no inline handler on the copy');
        assert.equal(copy.getAttribute('width'), '1600', 'the copy keeps its own pixel size');
        assert.match(copy.style.cssText, /^touch-action:none/);
        assert.deepEqual([copy.clientWidth, copy.clientHeight], [800, 450], 'the copy is laid out as the canvas was');
        // The canvas: never collapsed, out of the flow, out of sight.
        assert.deepEqual([canvas.clientWidth, canvas.clientHeight], before);
        const cs = computed(canvas);
        assert.equal(cs.position, 'fixed');
        assert.equal(cs.visibility, 'hidden');
        assert.notEqual(parse(canvas.getAttribute('style')).get('display'), 'none');

        restore();
        assert.deepEqual(body.children, [canvas, hud]);
        assert.equal(copy.parent, null);
        assert.equal(canvas.getAttribute('id'), 'game');
        assert.equal(canvas.getAttribute('style'), 'touch-action:none');
        assert.deepEqual([canvas.clientWidth, canvas.clientHeight], before);
    });

    test('a canvas with no id and no style attribute comes back with neither', () => {
        const canvas = glCanvas({});
        const { body } = page(canvas);
        const copy = copyOf(canvas);
        const restore = swapIn([{ canvas, copy }], computed);
        assert.equal(copy.getAttribute('id'), null);
        assert.equal(copy.style.width, '1600px', 'sized as the canvas is laid out');
        assert.deepEqual([canvas.clientWidth, canvas.clientHeight], [1600, 900]);
        restore();
        assert.deepEqual(body.children.slice(0, 1), [canvas]);
        assert.deepEqual(canvas.getAttributeNames().sort(), ['height', 'width']);
    });

    test('neither the pinned canvas nor its copy transitions or animates', () => {
        const canvas = glCanvas({ id: 'game', class: 'fade-in', style: 'transition:width 0.3s;animation:pulse 2s infinite' });
        page(canvas);
        const copy = copyOf(canvas);
        const restore = swapIn([{ canvas, copy }], computed);
        // The canvas: a transition would animate it into its pinned size, so its observed size would change after all.
        const pinned = canvas.getAttribute('style');
        assert.match(pinned, /transition:none !important/);
        assert.match(pinned, /animation:none !important/);
        // The copy: a new element with the canvas's class would start its animation from the first frame.
        assert.equal(parse(copy.getAttribute('style')).get('animation'), 'none');
        assert.equal(parse(copy.getAttribute('style')).get('transition'), 'none');
        restore();
        assert.equal(canvas.getAttribute('style'), 'transition:width 0.3s;animation:pulse 2s infinite');
    });

    test('padding in a border-box canvas: the same box while pinned', () => {
        const canvas = glCanvas({ id: 'pad' });
        page(canvas);
        const before = clientSize(canvas);
        const restore = swapIn([{ canvas, copy: copyOf(canvas) }], computed);
        // Pinned in content-box with the padding kept: content 780×430 plus 10px each side.
        assert.deepEqual([canvas.clientWidth, canvas.clientHeight], before);
        restore();
        assert.deepEqual(clientSize(canvas), before);
    });

    test('a throw on the second canvas puts the first back, and the error goes on', () => {
        const one = glCanvas({ id: 'game', style: 'cursor:none' });
        const two = glCanvas({ id: 'minimap' });
        two.failBefore = true;
        const { body, hud } = page(one, two);
        const c1 = copyOf(one);
        assert.throws(() => swapIn([{ canvas: one, copy: c1 }, { canvas: two, copy: copyOf(two) }], computed), /no room/);
        assert.deepEqual(body.children, [one, two, hud]);
        assert.equal(c1.parent, null);
        assert.equal(one.getAttribute('id'), 'game');
        assert.equal(one.getAttribute('style'), 'cursor:none');
        assert.equal(two.getAttribute('id'), 'minimap');
        assert.equal(two.getAttribute('style'), null);
        assert.deepEqual([one.clientWidth, one.clientHeight], [800, 450]);
    });
});
