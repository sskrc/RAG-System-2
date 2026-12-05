// IPC-2581 (the XML board exchange): the board profile, each layer's features (lines, arcs, polylines,
// contours and the standard pad primitives), the pad stacks of vias and pads, and the components' places.
// A feature's own Xform (rotation, mirror) is not applied.

import { parseXml, xAttr, xKid, xKids, xNum, type XmlNode } from '../ic/xmlLite';
import { DrawingBuilder, type Drawing } from './drawModel';
import { pillOutline } from './shapes';

const MAX_BYTES = 128 * 1024 * 1024;
const MAX_DEPTH = 24;

type Pad = { kind: 'circle'; d: number } | { kind: 'rect'; w: number; h: number } | { kind: 'oval'; w: number; h: number };

/** The points of the arc from (x0, y0) to (x1, y1) around (cx, cy), the end point included. */
function arcPoints(cx: number, cy: number, x0: number, y0: number, x1: number, y1: number, clockwise: boolean): number[] {
    const r = Math.hypot(x0 - cx, y0 - cy);
    const a0 = Math.atan2(y0 - cy, x0 - cx);
    const a1 = Math.atan2(y1 - cy, x1 - cx);
    const turn = Math.PI * 2;
    let sweep = clockwise ? -(((a0 - a1) % turn + turn) % turn) : ((a1 - a0) % turn + turn) % turn;
    if (Math.abs(sweep) < 1e-9) sweep = clockwise ? -turn : turn;
    const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 18)));
    const out: number[] = [];
    for (let i = 1; i <= steps; i++) {
        const a = a0 + (sweep * i) / steps;
        out.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
    }
    out[out.length - 2] = x1;
    out[out.length - 1] = y1;
    return out;
}

/** A Polygon / Polyline element's vertices (PolyBegin, PolyStepSegment, PolyStepCurve). */
function stepPoints(node: XmlNode, ox: number, oy: number): number[] {
    const pts: number[] = [];
    for (const step of node.children) {
        if (step.tag === 'PolyBegin' || step.tag === 'PolyStepSegment') {
            pts.push(xNum(step, 'x', 0) + ox, xNum(step, 'y', 0) + oy);
        } else if (step.tag === 'PolyStepCurve' && pts.length >= 2) {
            pts.push(...arcPoints(
                xNum(step, 'centerX', 0) + ox, xNum(step, 'centerY', 0) + oy, pts[pts.length - 2], pts[pts.length - 1],
                xNum(step, 'x', 0) + ox, xNum(step, 'y', 0) + oy, xAttr(step, 'clockwise') === 'true',
            ));
        }
    }
    return pts;
}

const lineWidth = (node: XmlNode): number => xNum(xKid(node, 'LineDesc'), 'lineWidth', 0);

export function parseIpc2581(bytes: Uint8Array): Drawing {
    if (bytes.length > MAX_BYTES) throw new Error('TOO_LARGE');
    const root = parseXml(new TextDecoder('utf-8').decode(bytes));
    if (root.tag !== 'IPC-2581') throw new Error('NOT_IPC2581');
    const b = new DrawingBuilder();

    const dictionary = new Map<string, Pad>();
    const content = xKid(root, 'Content');
    for (const dict of xKids(content, 'DictionaryStandard')) {
        for (const entry of xKids(dict, 'EntryStandard')) {
            const shape = entry.children[0];
            if (!shape) continue;
            const id = xAttr(entry, 'id');
            if (shape.tag === 'Circle') dictionary.set(id, { kind: 'circle', d: xNum(shape, 'diameter', 0) });
            else if (shape.tag === 'RectCenter') dictionary.set(id, { kind: 'rect', w: xNum(shape, 'width', 0), h: xNum(shape, 'height', 0) });
            else if (shape.tag === 'Oval') dictionary.set(id, { kind: 'oval', w: xNum(shape, 'width', 0), h: xNum(shape, 'height', 0) });
            else b.note('padShapes');
        }
    }

    const drawPad = (pad: Pad | undefined, layer: number, x: number, y: number) => {
        if (!pad) { b.arc(layer, x, y, 0.1, 0.1, 0, Math.PI * 2, { fill: true }); b.note('padShapes'); return; }
        if (pad.kind === 'circle') b.arc(layer, x, y, pad.d / 2, pad.d / 2, 0, Math.PI * 2, { fill: true });
        else if (pad.kind === 'rect') {
            const w = pad.w / 2;
            const h = pad.h / 2;
            b.poly(layer, [x - w, y - h, x + w, y - h, x + w, y + h, x - w, y + h], { closed: true, fill: true });
        } else {
            const outline = pillOutline(pad.w, pad.h);
            const pts: number[] = [];
            for (let i = 0; i < outline.length; i += 2) pts.push(x + outline[i], y + outline[i + 1]);
            b.poly(layer, pts, { closed: true, fill: true });
        }
    };

    const walk = (node: XmlNode, layer: number, depth: number) => {
        if (depth > MAX_DEPTH) return;
        let ox = 0;
        let oy = 0;
        for (const f of node.children) {
            switch (f.tag) {
                case 'Location': ox = xNum(f, 'x', 0); oy = xNum(f, 'y', 0); break;
                case 'Line':
                    b.poly(layer, [xNum(f, 'startX', 0) + ox, xNum(f, 'startY', 0) + oy, xNum(f, 'endX', 0) + ox, xNum(f, 'endY', 0) + oy], { width: lineWidth(f) });
                    break;
                case 'Arc': {
                    const sx = xNum(f, 'startX', 0) + ox;
                    const sy = xNum(f, 'startY', 0) + oy;
                    b.poly(layer, [sx, sy, ...arcPoints(xNum(f, 'centerX', 0) + ox, xNum(f, 'centerY', 0) + oy, sx, sy, xNum(f, 'endX', 0) + ox, xNum(f, 'endY', 0) + oy, xAttr(f, 'clockwise') === 'true')], { width: lineWidth(f) });
                    break;
                }
                case 'Polyline': b.poly(layer, stepPoints(f, ox, oy), { width: lineWidth(f) }); break;
                case 'Contour': {
                    const outer = xKid(f, 'Polygon');
                    if (outer) b.poly(layer, stepPoints(outer, ox, oy), { closed: true, fill: true });
                    for (const hole of xKids(f, 'Cutout')) b.poly(layer, stepPoints(hole, ox, oy), { closed: true });
                    break;
                }
                case 'StandardPrimitiveRef': drawPad(dictionary.get(xAttr(f, 'id')), layer, ox, oy); break;
                case 'Circle': drawPad({ kind: 'circle', d: xNum(f, 'diameter', 0) }, layer, ox, oy); break;
                case 'RectCenter': drawPad({ kind: 'rect', w: xNum(f, 'width', 0), h: xNum(f, 'height', 0) }, layer, ox, oy); break;
                case 'Oval': drawPad({ kind: 'oval', w: xNum(f, 'width', 0), h: xNum(f, 'height', 0) }, layer, ox, oy); break;
                case 'Set': case 'Features': case 'UserSpecial': walk(f, layer, depth + 1); break;
                default: break;
            }
        }
    };

    const ecad = xKid(root, 'Ecad');
    const cadData = xKid(ecad, 'CadData');
    const units = xAttr(xKid(ecad, 'CadHeader'), 'units');
    let steps = 0;
    for (const step of xKids(cadData, 'Step')) {
        steps++;
        const profile = xKid(step, 'Profile');
        const polygon = xKid(profile, 'Polygon');
        if (polygon) b.poly(b.layer('profile'), stepPoints(polygon, 0, 0), { closed: true });
        for (const stack of xKids(step, 'PadStack')) {
            for (const pad of xKids(stack, 'LayerPad')) {
                const loc = xKid(pad, 'Location');
                const ref = xKid(pad, 'StandardPrimitiveRef');
                drawPad(dictionary.get(xAttr(ref, 'id')), b.layer(xAttr(pad, 'layerRef')), xNum(loc, 'x', 0), xNum(loc, 'y', 0));
            }
            for (const hole of xKids(stack, 'LayerHole')) {
                const d = xNum(hole, 'diameter', 0);
                b.arc(b.layer('holes'), xNum(hole, 'x', 0), xNum(hole, 'y', 0), d / 2, d / 2, 0, Math.PI * 2);
            }
        }
        for (const lf of xKids(step, 'LayerFeature')) walk(lf, b.layer(xAttr(lf, 'layerRef')), 0);
        for (const comp of xKids(step, 'Component')) {
            const loc = xKid(comp, 'Location');
            b.text(b.layer('components'), xNum(loc, 'x', 0), xNum(loc, 'y', 0), 1, 0, xAttr(comp, 'refDes'));
        }
    }
    if (steps === 0) throw new Error('NO_STEP');

    b.info.push(['units', units]);
    b.info.push(['steps', String(steps)]);
    b.info.push(['stepNames', xKids(content, 'StepRef').map((s) => xAttr(s, 'name')).join(', ')]);
    b.info.push(['layers', String(xKids(cadData, 'Layer').length)]);
    return b.finish();
}
