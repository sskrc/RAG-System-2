import { INK } from './palette';

// The drawing the diagram readers (Dia, WaveDrom, Ditaa) all produce, and the
// viewer draws as SVG. Lengths are in SVG user units (pixels at 100%).

export interface Paint {
    fill?: string;
    stroke?: string;
    sw?: number;
    dash?: string;
}

export type SceneItem =
    | ({ k: 'rect'; x: number; y: number; w: number; h: number; r?: number } & Paint)
    | ({ k: 'ellipse'; cx: number; cy: number; rx: number; ry: number } & Paint)
    | ({ k: 'poly'; pts: Array<[number, number]>; closed?: boolean } & Paint)
    | {
        k: 'text';
        x: number;
        y: number;
        text: string;
        size: number;
        anchor?: 'start' | 'middle' | 'end';
        fill?: string;
        bold?: boolean;
        italic?: boolean;
        mono?: boolean;
        rot?: number;
    };

export interface Scene {
    items: SceneItem[];
    /** Lines the drawing could not draw (an unsupported object type). */
    skipped: number;
}

export interface Box {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
}

export function sceneBounds(items: readonly SceneItem[]): Box | null {
    const acc: { box: Box | null } = { box: null };
    const add = (x0: number, y0: number, x1: number, y1: number) => {
        if (![x0, y0, x1, y1].every(Number.isFinite)) return;
        const b = acc.box;
        acc.box = b ? { x0: Math.min(b.x0, x0), y0: Math.min(b.y0, y0), x1: Math.max(b.x1, x1), y1: Math.max(b.y1, y1) } : { x0, y0, x1, y1 };
    };
    for (const it of items) {
        if (it.k === 'rect') add(it.x, it.y, it.x + it.w, it.y + it.h);
        else if (it.k === 'ellipse') add(it.cx - it.rx, it.cy - it.ry, it.cx + it.rx, it.cy + it.ry);
        else if (it.k === 'poly') for (const [x, y] of it.pts) add(x, y, x, y);
        else {
            const w = it.text.length * it.size * (it.mono ? 0.6 : 0.58);
            const x0 = it.anchor === 'middle' ? it.x - w / 2 : it.anchor === 'end' ? it.x - w : it.x;
            if (it.rot) add(it.x - it.size, it.y - w, it.x + it.size, it.y + w);
            else add(x0, it.y - it.size, x0 + w, it.y + it.size * 0.3);
        }
    }
    return acc.box;
}

/** A filled triangle at `tip`, pointing along from -> tip. */
export function arrowHead(from: [number, number], tip: [number, number], size: number, color?: string): SceneItem {
    const a = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
    const spread = 0.45;
    const left: [number, number] = [tip[0] - size * Math.cos(a - spread), tip[1] - size * Math.sin(a - spread)];
    const right: [number, number] = [tip[0] - size * Math.cos(a + spread), tip[1] - size * Math.sin(a + spread)];
    return { k: 'poly', pts: [tip, left, right], closed: true, fill: color ?? INK, stroke: color ?? INK, sw: 1 };
}
