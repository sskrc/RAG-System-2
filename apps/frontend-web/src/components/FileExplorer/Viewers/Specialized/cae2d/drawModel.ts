// One model for every 2D drawing this viewer reads (Jw_cad, SXF, ScanNCut, Specctra, IPC-2581, ODB++):
// layers, polylines (an outline or a filled shape, with a stroke width in drawing units) and texts.

import { layerColor } from './palette';

/** The things a reader leaves out or approximates; each has a line under `preview.cae2d.note`. */
type NoteKey =
    | 'truncated' | 'blockMissing' | 'blockRecursive' | 'markerCodes' | 'images' | 'figuresEnded'
    | 'sxfAp202' | 'sxfSymbols' | 'padShapes';

interface DrawLayer { key: string; color: string; count: number }
interface DrawPoly { layer: number; pts: number[]; closed: boolean; fill: boolean; width: number }
interface DrawText { layer: number; x: number; y: number; height: number; angle: number; text: string }

export interface Drawing {
    layers: DrawLayer[];
    polys: DrawPoly[];
    texts: DrawText[];
    /** x0, y0, x1, y1 of everything drawn (stroke widths included). */
    bbox: [number, number, number, number];
    /** What the reader could not draw, as keys of `preview.cae2d.note.*`. */
    notes: NoteKey[];
    /** Name / value pairs for the information tab. */
    info: [string, string][];
}

/** Polylines and texts one drawing may hold; the rest are counted, not kept. */
const MAX_POLYS = 800_000;
const MAX_TEXTS = 50_000;
/** Segments of a full circle drawn as a polygon. */
const CIRCLE_SEGMENTS = 40;

export class DrawingBuilder {
    private readonly layerIndex = new Map<string, number>();
    private readonly layers: DrawLayer[] = [];
    private readonly polys: DrawPoly[] = [];
    private readonly texts: DrawText[] = [];
    private readonly noteSet = new Set<NoteKey>();
    readonly info: [string, string][] = [];
    private dropped = 0;
    private x0 = Infinity;
    private y0 = Infinity;
    private x1 = -Infinity;
    private y1 = -Infinity;

    layer(key: string): number {
        let i = this.layerIndex.get(key);
        if (i === undefined) {
            i = this.layers.length;
            this.layerIndex.set(key, i);
            this.layers.push({ key, color: layerColor(i), count: 0 });
        }
        return i;
    }

    note(key: NoteKey): void {
        this.noteSet.add(key);
    }

    private grow(x: number, y: number, pad: number): void {
        if (x - pad < this.x0) this.x0 = x - pad;
        if (y - pad < this.y0) this.y0 = y - pad;
        if (x + pad > this.x1) this.x1 = x + pad;
        if (y + pad > this.y1) this.y1 = y + pad;
    }

    poly(layer: number, pts: number[], opts: { closed?: boolean; fill?: boolean; width?: number } = {}): void {
        if (pts.length < 4) return;
        for (let i = 0; i < pts.length; i++) if (!Number.isFinite(pts[i])) return;
        if (this.polys.length >= MAX_POLYS) { this.dropped++; return; }
        const width = opts.width ?? 0;
        this.polys.push({ layer, pts, closed: opts.closed ?? false, fill: opts.fill ?? false, width });
        this.layers[layer].count++;
        for (let i = 0; i + 1 < pts.length; i += 2) this.grow(pts[i], pts[i + 1], width / 2);
    }

    text(layer: number, x: number, y: number, height: number, angle: number, text: string): void {
        if (!text || !Number.isFinite(x) || !Number.isFinite(y)) return;
        if (this.texts.length >= MAX_TEXTS) { this.dropped++; return; }
        this.texts.push({ layer, x, y, height: height > 0 ? height : 1, angle, text });
        this.layers[layer].count++;
        this.grow(x, y, 0);
    }

    /** An arc (or a whole circle) of an ellipse, as a polyline; angles in radians, counter-clockwise for a positive sweep. */
    arc(layer: number, cx: number, cy: number, rx: number, ry: number, start: number, sweep: number, opts: { fill?: boolean; width?: number; tilt?: number } = {}): void {
        const full = Math.abs(sweep) >= Math.PI * 2 - 1e-9;
        const steps = Math.max(8, Math.ceil(CIRCLE_SEGMENTS * Math.min(1, Math.abs(sweep) / (Math.PI * 2)) * 1.5));
        const tilt = opts.tilt ?? 0;
        const ct = Math.cos(tilt);
        const st = Math.sin(tilt);
        const pts: number[] = [];
        const count = full ? steps : steps + 1;
        for (let i = 0; i < count; i++) {
            const a = start + (sweep * i) / steps;
            const ex = rx * Math.cos(a);
            const ey = ry * Math.sin(a);
            pts.push(cx + ex * ct - ey * st, cy + ex * st + ey * ct);
        }
        this.poly(layer, pts, { closed: full, fill: opts.fill, width: opts.width });
    }

    finish(info: [string, string][] = this.info): Drawing {
        if (this.dropped > 0) this.note('truncated');
        const empty = !Number.isFinite(this.x0);
        return {
            layers: this.layers,
            polys: this.polys,
            texts: this.texts,
            bbox: empty ? [0, 0, 1, 1] : [this.x0, this.y0, this.x1, this.y1],
            notes: [...this.noteSet],
            info,
        };
    }
}
