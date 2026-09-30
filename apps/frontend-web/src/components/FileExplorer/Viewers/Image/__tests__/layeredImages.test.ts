import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Layer } from 'ag-psd';
import { XCFParser } from '@theprogrammingiantpanda/xcfreader/browser';
import { buildPsdLayerTree, composePsd, type PsdLayerNode } from '../psdComposite';
import { renderXcfLayers } from '../xcfRender';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

/*
 * A 2D canvas that is just RGBA floats (straight alpha), with the two
 * composite operations the PSD compositor uses. Enough to check which layer
 * lands on which pixel without a DOM.
 */
type RGBA = [number, number, number, number];

class FakeCanvas {
    px: RGBA[];
    readonly ctx: FakeContext;
    constructor(public width: number, public height: number, fill: RGBA = [0, 0, 0, 0]) {
        this.px = Array.from({ length: width * height }, () => [...fill] as RGBA);
        this.ctx = new FakeContext(this);
    }
    getContext() {
        return this.ctx;
    }
    at(x: number, y = 0): RGBA {
        return this.px[y * this.width + x].map(v => Math.round(v * 100) / 100) as RGBA;
    }
}

class FakeContext {
    globalAlpha = 1;
    globalCompositeOperation = 'source-over';
    private stack: Array<[number, string]> = [];
    constructor(private canvas: FakeCanvas) {}
    save() { this.stack.push([this.globalAlpha, this.globalCompositeOperation]); }
    restore() { [this.globalAlpha, this.globalCompositeOperation] = this.stack.pop()!; }
    clearRect() { for (const p of this.canvas.px) p.fill(0); }
    drawImage(src: FakeCanvas, dx: number, dy: number) {
        for (let y = 0; y < src.height; y++) {
            for (let x = 0; x < src.width; x++) {
                const tx = x + dx, ty = y + dy;
                if (tx < 0 || ty < 0 || tx >= this.canvas.width || ty >= this.canvas.height) continue;
                const s = src.px[y * src.width + x];
                const d = this.canvas.px[ty * this.canvas.width + tx];
                const sa = s[3] * this.globalAlpha;
                const da = d[3];
                if (this.globalCompositeOperation === 'source-atop') {
                    for (let c = 0; c < 3; c++) d[c] = s[c] * sa + d[c] * (1 - sa);
                } else {
                    const oa = sa + da * (1 - sa);
                    for (let c = 0; c < 3; c++) d[c] = oa === 0 ? 0 : (s[c] * sa + d[c] * da * (1 - sa)) / oa;
                    d[3] = oa;
                }
            }
        }
    }
}

const RED: RGBA = [1, 0, 0, 1];
const BLUE: RGBA = [0, 0, 1, 1];
const GREEN: RGBA = [0, 1, 0, 1];

const layer = (name: string, extra: Partial<Layer> & { fill?: RGBA; w?: number } = {}): Layer => {
    const { fill, w, ...rest } = extra;
    return {
        name,
        ...(fill ? { canvas: new FakeCanvas(w ?? 4, 1, fill) as unknown as HTMLCanvasElement } : {}),
        ...rest,
    };
};

const compose = (tree: PsdLayerNode[], width = 4) => {
    const out = new FakeCanvas(width, 1);
    const pool: FakeCanvas[] = [];
    composePsd(out.ctx as unknown as CanvasRenderingContext2D, tree, {
        width,
        height: 1,
        groupCanvas: depth => (pool[depth] ??= new FakeCanvas(width, 1)) as unknown as HTMLCanvasElement,
    });
    return out;
};

const idCounter = () => {
    let n = 0;
    return () => n++;
};

describe('PSD clipping (PA-221)', () => {
    it('attaches each clipping layer to the nearest non-clipping layer below it', () => {
        // ag-psd order: bottom to top.
        const tree = buildPsdLayerTree([
            layer('bg'),
            layer('base'),
            layer('shade', { clipping: true }),
            layer('light', { clipping: true }),
            layer('top'),
            layer('top-clip', { clipping: true }),
        ], idCounter());
        expect(tree.map(n => n.name)).toEqual(['bg', 'base', 'top']);
        expect(tree[1].clippingLayers!.map(n => n.name)).toEqual(['shade', 'light']);
        // The topmost clipping layer used to find no target and vanish.
        expect(tree[2].clippingLayers!.map(n => n.name)).toEqual(['top-clip']);
        expect(tree[0].clippingLayers).toEqual([]);
    });

    it('keeps a clipping layer with nothing below it as an ordinary layer, per group', () => {
        const tree = buildPsdLayerTree([
            layer('orphan', { clipping: true }),
            layer('folder', { children: [layer('inner-orphan', { clipping: true }), layer('inner')] }),
        ], idCounter());
        expect(tree.map(n => n.name)).toEqual(['orphan', 'folder']);
        expect(tree[1].children!.map(n => n.name)).toEqual(['inner-orphan', 'inner']);
    });

    it('paints the clip only over its base, not over the layers below', () => {
        // Red background everywhere, a blue base on pixels 1-2, a green clip everywhere.
        const tree = buildPsdLayerTree([
            layer('bg', { fill: RED }),
            layer('base', { fill: BLUE, w: 2, left: 1 }),
            layer('clip', { fill: GREEN, clipping: true }),
        ], idCounter());
        const out = compose(tree);
        expect(out.at(0)).toEqual(RED);
        expect(out.at(1)).toEqual(GREEN);
        expect(out.at(2)).toEqual(GREEN);
        expect(out.at(3)).toEqual(RED);
    });

    it('applies the base opacity to the whole group and the clip opacity to the clip', () => {
        const tree = buildPsdLayerTree([
            layer('bg', { fill: RED }),
            layer('base', { fill: BLUE, opacity: 0.5 }),
            layer('clip', { fill: GREEN, clipping: true, opacity: 0.5 }),
        ], idCounter());
        // Group = half blue, half green; then half of that over red.
        expect(compose(tree).at(0)).toEqual([0.5, 0.25, 0.25, 1]);
    });

    it('hides the clips with a hidden base, and skips a hidden clip', () => {
        const hiddenBase = buildPsdLayerTree([
            layer('bg', { fill: RED }),
            layer('base', { fill: BLUE, hidden: true }),
            layer('clip', { fill: GREEN, clipping: true }),
        ], idCounter());
        expect(compose(hiddenBase).at(0)).toEqual(RED);
        const hiddenClip = buildPsdLayerTree([
            layer('base', { fill: BLUE }),
            layer('clip', { fill: GREEN, clipping: true, hidden: true }),
        ], idCounter());
        expect(compose(hiddenClip).at(0)).toEqual(BLUE);
    });

    it('clips to a folder by its composite', () => {
        const tree = buildPsdLayerTree([
            layer('bg', { fill: RED }),
            layer('folder', { children: [layer('part', { fill: BLUE, w: 1, left: 3 })] }),
            layer('clip', { fill: GREEN, clipping: true }),
        ], idCounter());
        const out = compose(tree);
        expect(out.at(0)).toEqual(RED);
        expect(out.at(3)).toEqual(GREEN);
    });
});

describe('XCF layer visibility from the UI (PA-267)', () => {
    // 8x8: a blue background, and a red 4x4 layer at (2,2) saved hidden.
    // Layer 0 is the top one (XCF stores layers top first).
    const parse = () => XCFParser.parseBuffer(new Uint8Array(readFileSync(join(FIXTURES, 'hidden-layer.xcf'))));
    const pixel = (data: Uint8ClampedArray, x: number, y: number) => Array.from(data.slice((y * 8 + x) * 4, (y * 8 + x) * 4 + 4));

    it('draws a layer saved hidden once the UI shows it', () => {
        const parser = parse();
        expect(parser.layers.map(l => [l.name, l.isVisible])).toEqual([['hidden-red', false], ['bg', true]]);
        const shown = renderXcfLayers(parser, [0, 1]);
        expect(pixel(shown, 3, 3)).toEqual([255, 0, 0, 255]);
        expect(pixel(shown, 0, 0)).toEqual([0, 0, 255, 255]);
        // The file's flag is back afterwards.
        expect(parser.layers[0].isVisible).toBe(false);
    });

    it('leaves out the layers the UI hides, whatever the file says', () => {
        const parser = parse();
        expect(pixel(renderXcfLayers(parser, [1]), 3, 3)).toEqual([0, 0, 255, 255]);
        expect(pixel(renderXcfLayers(parser, [0]), 0, 0)).toEqual([0, 0, 0, 0]);
    });
});
