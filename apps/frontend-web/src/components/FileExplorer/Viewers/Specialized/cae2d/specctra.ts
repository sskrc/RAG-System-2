// Specctra DSN (the board exchange text of autorouters such as Freerouting): an S-expression with the board
// outline, copper planes and keep-outs, the library of pad stacks and images, the placement of components and
// the routed wires and vias. Drawn as the board sees them: outline, planes, pads, outlines of the parts, wires.

import { DrawingBuilder, type Drawing } from './drawModel';

type Node = { name: string; args: (Node | string)[] };

const MAX_BYTES = 128 * 1024 * 1024;
const MAX_DEPTH = 64;

/** Reads the S-expression: parentheses, quoted strings and bare words. */
function parseTree(text: string): Node {
    let p = 0;
    const n = text.length;
    const word = (): string | null => {
        while (p < n && /\s/.test(text[p])) p++;
        if (p >= n) return null;
        const c = text[p];
        if (c === '(' || c === ')') return null;
        if (c === '"') {
            const end = text.indexOf('"', p + 1);
            const stop = end < 0 ? n : end;
            const s = text.slice(p + 1, stop);
            p = stop + 1;
            return s;
        }
        let q = p;
        while (q < n && !/[\s()]/.test(text[q])) q++;
        const s = text.slice(p, q);
        p = q;
        return s;
    };
    const readNode = (depth: number): Node => {
        if (depth > MAX_DEPTH) throw new Error('TOO_DEEP');
        p++;
        const name = (word() ?? '').toLowerCase();
        const node: Node = { name, args: [] };
        for (;;) {
            while (p < n && /\s/.test(text[p])) p++;
            if (p >= n) break;
            const c = text[p];
            if (c === ')') { p++; break; }
            if (c === '(') node.args.push(readNode(depth + 1));
            else {
                const w = word();
                if (w === null) break;
                node.args.push(w);
            }
        }
        return node;
    };
    while (p < n && text[p] !== '(') p++;
    if (p >= n) throw new Error('NOT_DSN');
    return readNode(0);
}

const children = (node: Node, name: string): Node[] => node.args.filter((a): a is Node => typeof a !== 'string' && a.name === name);
const child = (node: Node, name: string): Node | undefined => children(node, name)[0];
const words = (node: Node): string[] => node.args.filter((a): a is string => typeof a === 'string');
const numbers = (list: string[]): number[] => list.map(Number).filter((v) => Number.isFinite(v));

interface Shape { kind: string; layer: string; width: number; pts: number[] }

function readShape(node: Node): Shape | null {
    const w = words(node);
    const kind = node.name;
    if (kind === 'circle') return { kind, layer: w[0] ?? '', width: Number(w[1]) || 0, pts: numbers(w.slice(2)) };
    if (kind === 'rect') return { kind, layer: w[0] ?? '', width: 0, pts: numbers(w.slice(1)) };
    if (kind === 'path' || kind === 'polygon') return { kind, layer: w[0] ?? '', width: Number(w[1]) || 0, pts: numbers(w.slice(2)) };
    return null;
}

export function parseDsn(bytes: Uint8Array): Drawing {
    if (bytes.length > MAX_BYTES) throw new Error('TOO_LARGE');
    const root = parseTree(new TextDecoder('utf-8').decode(bytes));
    if (root.name !== 'pcb') throw new Error('NOT_DSN');
    const b = new DrawingBuilder();
    const boardName = words(root)[0] ?? '';

    const structure = child(root, 'structure');
    const copper = (structure ? children(structure, 'layer') : []).map((l) => words(l)[0] ?? '');
    const resolution = child(root, 'resolution');
    const unit = child(root, 'unit');

    const outline = b.layer('boundary');
    if (structure) {
        for (const boundary of children(structure, 'boundary')) {
            for (const g of boundary.args) {
                if (typeof g === 'string') continue;
                const s = readShape(g);
                if (!s) continue;
                if (s.kind === 'rect') b.poly(outline, [s.pts[0], s.pts[1], s.pts[2], s.pts[1], s.pts[2], s.pts[3], s.pts[0], s.pts[3]], { closed: true });
                else b.poly(outline, s.pts, { closed: s.kind === 'polygon' });
            }
        }
        for (const plane of children(structure, 'plane')) {
            for (const g of plane.args) {
                if (typeof g === 'string' || g.name !== 'polygon') continue;
                const s = readShape(g);
                if (s) b.poly(b.layer(s.layer), s.pts, { closed: true, fill: true });
            }
        }
        for (const keepout of [...children(structure, 'keepout'), ...children(structure, 'place_keepout')]) {
            for (const g of keepout.args) {
                if (typeof g === 'string') continue;
                const s = readShape(g);
                if (!s) continue;
                if (s.kind === 'rect') b.poly(b.layer('keepout'), [s.pts[0], s.pts[1], s.pts[2], s.pts[1], s.pts[2], s.pts[3], s.pts[0], s.pts[3]], { closed: true });
                else b.poly(b.layer('keepout'), s.pts, { closed: true });
            }
        }
    }

    const library = child(root, 'library');
    const padstacks = new Map<string, Shape[]>();
    const images = new Map<string, Node>();
    if (library) {
        for (const ps of children(library, 'padstack')) {
            const shapes: Shape[] = [];
            for (const sh of children(ps, 'shape')) {
                for (const g of sh.args) {
                    if (typeof g === 'string') continue;
                    const s = readShape(g);
                    if (s) shapes.push(s);
                }
            }
            padstacks.set(words(ps)[0] ?? '', shapes);
        }
        for (const im of children(library, 'image')) images.set(words(im)[0] ?? '', im);
    }

    type Transform = (x: number, y: number) => [number, number];
    const drawShape = (s: Shape, at: Transform, layerName: string) => {
        const layer = b.layer(layerName);
        if (s.kind === 'circle') {
            const [cx, cy] = at(s.pts[0] ?? 0, s.pts[1] ?? 0);
            b.arc(layer, cx, cy, s.width / 2, s.width / 2, 0, Math.PI * 2, { fill: true });
        } else if (s.kind === 'rect' && s.pts.length >= 4) {
            const [x0, y0, x1, y1] = s.pts;
            const pts: number[] = [];
            for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) pts.push(...at(x, y));
            b.poly(layer, pts, { closed: true, fill: true });
        } else if (s.kind === 'path' || s.kind === 'polygon') {
            const pts: number[] = [];
            for (let i = 0; i + 1 < s.pts.length; i += 2) pts.push(...at(s.pts[i], s.pts[i + 1]));
            b.poly(layer, pts, { closed: s.kind === 'polygon', fill: s.kind === 'polygon', width: s.width });
        }
    };

    const placement = child(root, 'placement');
    let parts = 0;
    if (placement) {
        for (const comp of children(placement, 'component')) {
            const image = images.get(words(comp)[0] ?? '');
            for (const place of children(comp, 'place')) {
                parts++;
                const w = words(place);
                const [x, y, rot] = [Number(w[1]), Number(w[2]), Number(w[4]) || 0];
                if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
                const back = (w[3] ?? '').toLowerCase() === 'back';
                const theta = (rot * Math.PI) / 180;
                const c = Math.cos(theta);
                const s = Math.sin(theta);
                const at: Transform = (px, py) => {
                    const mx = back ? -px : px;
                    return [x + mx * c - py * s, y + mx * s + py * c];
                };
                b.text(b.layer('ref'), x, y, 600, 0, w[0] ?? '');
                if (!image) continue;
                const ol = child(image, 'outline');
                if (ol) {
                    for (const g of ol.args) {
                        if (typeof g === 'string') continue;
                        const sh = readShape(g);
                        if (sh) drawShape(sh, at, 'outline');
                    }
                }
                for (const pin of children(image, 'pin')) {
                    const pw = words(pin);
                    const stack = padstacks.get(pw[0] ?? '');
                    const px = Number(pw[2]);
                    const py = Number(pw[3]);
                    if (!stack || !Number.isFinite(px) || !Number.isFinite(py)) continue;
                    const first = stack.find((sh) => copper.length === 0 || copper.includes(sh.layer)) ?? stack[0];
                    if (!first) continue;
                    const pinAt: Transform = (qx, qy) => at(px + qx, py + qy);
                    drawShape(first, pinAt, 'pad');
                }
            }
        }
    }

    const wiring = child(root, 'wiring');
    let wires = 0;
    let vias = 0;
    if (wiring) {
        for (const wire of children(wiring, 'wire')) {
            for (const g of wire.args) {
                if (typeof g === 'string') continue;
                const s = readShape(g);
                if (s && (s.kind === 'path' || s.kind === 'polygon')) {
                    b.poly(b.layer(s.layer), s.pts, { width: s.width });
                    wires++;
                }
            }
        }
        for (const via of children(wiring, 'via')) {
            const w = words(via);
            const stack = padstacks.get(w[0] ?? '');
            const x = Number(w[1]);
            const y = Number(w[2]);
            if (!stack || !Number.isFinite(x) || !Number.isFinite(y)) continue;
            vias++;
            const first = stack[0];
            if (first) drawShape(first, (px, py) => [x + px, y + py], 'via');
        }
    }

    b.info.push(['name', boardName]);
    if (resolution) b.info.push(['resolution', words(resolution).join(' ')]);
    if (unit) b.info.push(['unit', words(unit).join(' ')]);
    b.info.push(['copperLayers', copper.join(', ')]);
    b.info.push(['padstacks', String(padstacks.size)]);
    b.info.push(['parts', String(parts)]);
    b.info.push(['wires', String(wires)]);
    b.info.push(['vias', String(vias)]);
    const nets = child(root, 'network');
    if (nets) b.info.push(['nets', String(children(nets, 'net').length)]);
    return b.finish();
}
