import { TRACK } from './palette';
import type { Gene, Transcript } from './gff';

// Drawing for the locus view: a ruler, signal plots, interval / variant
// tracks and gene models, stacked on one canvas that shares one x axis. The
// functions are pure over (context, size, view, layers) and return the
// regions a pointer can hit.

export interface ItemInfo {
    title: string;
    lines: [string, string][];
    chrom: string;
    /** 0-based half-open. */
    start: number;
    end: number;
}

/** A glyph's details, built only when a pointer asks (a view may hold thousands). */
type ItemRef = ItemInfo | (() => ItemInfo);
export const resolveItem = (r: ItemRef): ItemInfo => (typeof r === 'function' ? r() : r);

export interface Glyph {
    start: number;
    end: number;
    label: string;
    strand: string;
    color?: string;
    blocks?: [number, number][] | null;
    thick?: [number, number];
    /** A transcript: its exon / CDS / UTR parts. */
    model?: Transcript;
    item: ItemRef;
}

export interface SignalLayer {
    type: 'signal';
    label: string;
    spans: { start: number; end: number; value: number; min?: number; max?: number }[];
    /** Fixed y range; auto from the visible values otherwise. */
    range?: [number, number];
}

export interface GlyphLayer {
    type: 'glyphs';
    label: string;
    glyphs: Glyph[];
    /** Glyphs are 1-bp marks (variants): never thinner than a few pixels. */
    marks?: boolean;
}

export interface GeneLayer {
    type: 'genes';
    label: string;
    genes: { gene: Gene; transcripts: Transcript[] }[];
}

export type Layer = SignalLayer | GlyphLayer | GeneLayer;

export interface View {
    start: number;
    end: number;
}

export interface Hit {
    x: number;
    y: number;
    w: number;
    h: number;
    item: ItemRef;
}

const RULER_H = 30;
const LAYER_GAP = 6;
const LABEL_H = 14;
const LANE_H = 16;
const GENE_LANE_H = 24;
const SIGNAL_H = 130;
const MAX_LANES = 14;
const MAX_GENE_LANES = 40;
/** More glyphs than this in view are drawn as a density histogram. */
const DENSITY_ABOVE = 3000;

const FONT = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
const MONO = '10px ui-monospace, SFMono-Regular, Menlo, monospace';

export const niceStep = (span: number, target: number): number => {
    const raw = span / Math.max(1, target);
    const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
    const m = raw / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
};

const fmtBp = (n: number): string => Math.round(n).toLocaleString('en-US');

const shortBp = (n: number, step: number): string => {
    if (step >= 1e6) return `${+(n / 1e6).toFixed(2)} Mb`;
    if (step >= 1e3) return `${+(n / 1e3).toFixed(1)} kb`;
    return fmtBp(n);
};

/** Greedy lane assignment: each glyph goes in the first lane whose last glyph (and label) ended before it. */
function packLanes(glyphs: Glyph[], toX: (p: number) => number, showLabels: boolean, maxLanes: number): { lane: number; x0: number; x1: number }[] {
    const laneEnd: number[] = [];
    const out: { lane: number; x0: number; x1: number }[] = [];
    for (const g of glyphs) {
        const x0 = toX(g.start);
        const x1 = Math.max(toX(g.end), x0 + 2);
        const labelEnd = showLabels && g.label ? x1 + 6 + g.label.length * 6 : x1;
        let lane = laneEnd.findIndex(e => e + 3 < x0);
        if (lane < 0) lane = laneEnd.length < maxLanes ? laneEnd.length : maxLanes - 1;
        laneEnd[lane] = Math.max(laneEnd[lane] ?? -Infinity, labelEnd);
        out.push({ lane, x0, x1 });
    }
    return out;
}

const visible = <T extends { start: number; end: number }>(xs: T[], view: View): T[] => {
    const out: T[] = [];
    for (const x of xs) if (x.end > view.start && x.start < view.end) out.push(x);
    return out;
};

/** Height of each layer for the current view: signal fixed, glyph tracks by lane count. */
export function layerHeights(layers: Layer[], view: View, width: number): number[] {
    const toX = (p: number) => ((p - view.start) / (view.end - view.start)) * width;
    return layers.map((l) => {
        if (l.type === 'signal') return LABEL_H + SIGNAL_H;
        if (l.type === 'glyphs') {
            const vis = visible(l.glyphs, view);
            if (vis.length > DENSITY_ABOVE) return LABEL_H + 44;
            const lanes = vis.length ? Math.max(...packLanes(vis, toX, !l.marks, MAX_LANES).map(p => p.lane)) + 1 : 1;
            return LABEL_H + lanes * LANE_H + 4;
        }
        const rows = l.genes.reduce((s, g) => s + g.transcripts.length, 0);
        return LABEL_H + Math.max(1, Math.min(MAX_GENE_LANES, rows)) * GENE_LANE_H + 4;
    });
}

function drawRuler(ctx: CanvasRenderingContext2D, w: number, view: View, ink: string) {
    const span = view.end - view.start;
    const step = niceStep(span, Math.max(2, w / 110));
    ctx.fillStyle = ink;
    ctx.strokeStyle = TRACK.ruler;
    ctx.font = FONT;
    ctx.textBaseline = 'top';
    ctx.beginPath();
    ctx.moveTo(0, RULER_H - 0.5);
    ctx.lineTo(w, RULER_H - 0.5);
    for (let p = Math.ceil(view.start / step) * step; p < view.end; p += step) {
        const x = Math.round(((p - view.start) / span) * w) + 0.5;
        ctx.moveTo(x, RULER_H - 7);
        ctx.lineTo(x, RULER_H - 1);
        ctx.fillText(shortBp(p, step), x + 3, 4);
    }
    ctx.stroke();
}

function drawGrid(ctx: CanvasRenderingContext2D, w: number, h: number, view: View) {
    const span = view.end - view.start;
    const step = niceStep(span, Math.max(2, w / 110));
    ctx.strokeStyle = TRACK.rulerGrid;
    ctx.beginPath();
    for (let p = Math.ceil(view.start / step) * step; p < view.end; p += step) {
        const x = Math.round(((p - view.start) / span) * w) + 0.5;
        ctx.moveTo(x, RULER_H);
        ctx.lineTo(x, h);
    }
    ctx.stroke();
}

function drawSignal(ctx: CanvasRenderingContext2D, y0: number, w: number, view: View, l: SignalLayer) {
    const top = y0 + LABEL_H;
    const h = SIGNAL_H;
    const span = view.end - view.start;
    const toX = (p: number) => ((p - view.start) / span) * w;
    // Per-pixel aggregates: max / min / mean of the spans touching each column.
    const cols = Math.max(1, Math.ceil(w));
    const vmax = new Float32Array(cols).fill(-Infinity);
    const vmin = new Float32Array(cols).fill(Infinity);
    const vsum = new Float32Array(cols);
    const vn = new Uint32Array(cols);
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of l.spans) {
        if (s.end <= view.start || s.start >= view.end) continue;
        const a = Math.max(0, Math.floor(toX(s.start)));
        const b = Math.min(cols - 1, Math.max(a, Math.ceil(toX(s.end)) - 1));
        const smax = s.max ?? s.value;
        const smin = s.min ?? s.value;
        for (let c = a; c <= b; c++) {
            if (smax > vmax[c]) vmax[c] = smax;
            if (smin < vmin[c]) vmin[c] = smin;
            vsum[c] += s.value;
            vn[c]++;
        }
        if (smax > hi) hi = smax;
        if (smin < lo) lo = smin;
    }
    if (!Number.isFinite(lo)) { ctx.fillStyle = TRACK.ruler; ctx.font = FONT; ctx.fillText('—', 4, top + h / 2); return; }
    const [ymin, ymax] = l.range ?? [Math.min(0, lo), Math.max(0, hi) || 1];
    const range = ymax - ymin || 1;
    const toY = (v: number) => top + h - 4 - ((v - ymin) / range) * (h - 8);
    const zero = toY(Math.max(ymin, Math.min(ymax, 0)));
    ctx.fillStyle = TRACK.signalEnvelope;
    for (let c = 0; c < cols; c++) {
        if (!vn[c]) continue;
        ctx.fillRect(c, toY(vmax[c]), 1, Math.max(1, toY(vmin[c]) - toY(vmax[c])));
    }
    for (let c = 0; c < cols; c++) {
        if (!vn[c]) continue;
        const v = vsum[c] / vn[c];
        const y = toY(v);
        ctx.fillStyle = v < 0 ? TRACK.signalNegative : TRACK.signalFill;
        ctx.fillRect(c, Math.min(y, zero), 1, Math.max(1, Math.abs(zero - y)));
    }
    ctx.strokeStyle = TRACK.zeroLine;
    ctx.beginPath();
    ctx.moveTo(0, zero + 0.5);
    ctx.lineTo(w, zero + 0.5);
    ctx.stroke();
    ctx.fillStyle = TRACK.ruler;
    ctx.font = MONO;
    ctx.textBaseline = 'top';
    ctx.fillText(`[${+ymin.toPrecision(3)} – ${+ymax.toPrecision(3)}]`, w - 120, top + 2);
}

function drawGlyphs(ctx: CanvasRenderingContext2D, y0: number, w: number, view: View, l: GlyphLayer, hits: Hit[]) {
    const top = y0 + LABEL_H;
    const span = view.end - view.start;
    const toX = (p: number) => ((p - view.start) / span) * w;
    const vis = visible(l.glyphs, view);
    if (vis.length > DENSITY_ABOVE) {
        const bins = Math.max(1, Math.floor(w / 3));
        const counts = new Uint32Array(bins);
        for (const g of vis) counts[Math.min(bins - 1, Math.max(0, Math.floor(((g.start - view.start) / span) * bins)))]++;
        const peak = counts.reduce((m, c) => Math.max(m, c), 1);
        ctx.fillStyle = TRACK.density;
        for (let i = 0; i < bins; i++) {
            const bh = (counts[i] / peak) * 40;
            if (bh > 0) ctx.fillRect(i * 3, top + 42 - bh, 2, bh);
        }
        ctx.fillStyle = TRACK.ruler;
        ctx.font = MONO;
        ctx.textBaseline = 'top';
        ctx.fillText(`max ${peak.toLocaleString()}`, w - 90, top);
        return;
    }
    const packed = packLanes(vis, toX, !l.marks, MAX_LANES);
    ctx.font = FONT;
    ctx.textBaseline = 'middle';
    vis.forEach((g, i) => {
        const { lane, x0, x1 } = packed[i];
        const y = top + lane * LANE_H;
        const cy = y + LANE_H / 2 - 1;
        const color = g.color ?? TRACK.feature;
        const width = Math.max(l.marks ? 3 : 2, x1 - x0);
        if (g.blocks && g.blocks.length > 1) {
            ctx.strokeStyle = color;
            ctx.beginPath();
            ctx.moveTo(x0, cy + 0.5);
            ctx.lineTo(x1, cy + 0.5);
            ctx.stroke();
            ctx.fillStyle = color;
            for (const [bs, be] of g.blocks) {
                const bx = toX(bs);
                ctx.fillRect(bx, y + 3, Math.max(1, toX(be) - bx), LANE_H - 8);
            }
        } else {
            ctx.fillStyle = color;
            ctx.fillRect(x0, y + (l.marks ? 2 : 3), width, LANE_H - (l.marks ? 6 : 8));
        }
        if (!l.marks && g.label && x1 - x0 >= 0) {
            ctx.fillStyle = TRACK.geneLabel;
            ctx.fillText(g.label, x1 + 4, cy);
        }
        hits.push({ x: x0 - 1, y, w: width + 2, h: LANE_H, item: g.item });
    });
}

function arrows(ctx: CanvasRenderingContext2D, x0: number, x1: number, cy: number, strand: string) {
    if (strand !== '+' && strand !== '-') return;
    const dir = strand === '+' ? 1 : -1;
    ctx.strokeStyle = TRACK.intron;
    for (let x = x0 + 8; x < x1 - 4; x += 14) {
        ctx.beginPath();
        ctx.moveTo(x - 2 * dir, cy - 3);
        ctx.lineTo(x + 1 * dir, cy);
        ctx.lineTo(x - 2 * dir, cy + 3);
        ctx.stroke();
    }
}

function drawGenes(ctx: CanvasRenderingContext2D, y0: number, w: number, view: View, l: GeneLayer, hits: Hit[], selected: string | null) {
    const top = y0 + LABEL_H;
    const span = view.end - view.start;
    const toX = (p: number) => ((p - view.start) / span) * w;
    ctx.font = FONT;
    ctx.textBaseline = 'middle';
    let row = 0;
    outer: for (const { gene, transcripts } of l.genes) {
        for (const t of transcripts) {
            if (row >= MAX_GENE_LANES) break outer;
            const y = top + row * GENE_LANE_H;
            const cy = y + GENE_LANE_H / 2 - 3;
            const x0 = toX(t.start);
            const x1 = Math.max(toX(t.end), x0 + 2);
            const isSel = selected !== null && selected === gene.id;
            ctx.strokeStyle = isSel ? TRACK.selected : TRACK.intron;
            ctx.beginPath();
            ctx.moveTo(x0, cy + 0.5);
            ctx.lineTo(x1, cy + 0.5);
            ctx.stroke();
            arrows(ctx, Math.max(0, x0), Math.min(w, x1), cy + 0.5, t.strand);
            const cdsRanges = t.cds;
            for (const [es, ee] of t.exons) {
                const ex = toX(es);
                const ew = Math.max(1, toX(ee) - ex);
                ctx.fillStyle = TRACK.utr;
                ctx.fillRect(ex, cy - 3, ew, 7);
                // The coding part of this exon is full height.
                for (const [cs, ce] of cdsRanges) {
                    const s = Math.max(es, cs);
                    const e = Math.min(ee, ce);
                    if (e > s) {
                        ctx.fillStyle = TRACK.cds;
                        ctx.fillRect(toX(s), cy - 6, Math.max(1, toX(e) - toX(s)), 13);
                    }
                }
                if (!cdsRanges.length) { ctx.fillStyle = TRACK.exon; ctx.fillRect(ex, cy - 5, ew, 11); }
            }
            ctx.fillStyle = isSel ? TRACK.selected : TRACK.geneLabel;
            const label = transcripts.length > 1 || t.name !== gene.name ? `${gene.name} · ${t.name}` : gene.name;
            const lx = x1 + 5;
            if (lx + 20 < w) ctx.fillText(label, lx, cy);
            else if (x0 > 60) { ctx.textAlign = 'right'; ctx.fillText(label, x0 - 5, cy); ctx.textAlign = 'left'; }
            hits.push({
                x: x0, y, w: x1 - x0, h: GENE_LANE_H,
                item: {
                    title: gene.name, chrom: gene.seqid, start: gene.start, end: gene.end,
                    lines: [
                        ['gene', gene.id || gene.name], ['transcript', t.name], ['type', t.type], ['strand', t.strand],
                        ['location', `${gene.seqid}:${fmtBp(t.start + 1)}-${fmtBp(t.end)}`], ['exons', String(t.exons.length)],
                    ],
                },
            });
            row++;
        }
    }
}

/** Paint every layer under a ruler; returns the pointer-hit regions. */
export function drawLocus(
    ctx: CanvasRenderingContext2D, width: number, height: number, view: View, layers: Layer[], heights: number[],
    ink: string, ground: string, selectedGene: string | null,
): Hit[] {
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    drawGrid(ctx, width, height, view);
    drawRuler(ctx, width, view, ink);
    const hits: Hit[] = [];
    let y = RULER_H + LAYER_GAP;
    layers.forEach((l, i) => {
        ctx.fillStyle = ink;
        ctx.font = FONT;
        ctx.textBaseline = 'top';
        ctx.fillText(l.label, 4, y);
        if (l.type === 'signal') drawSignal(ctx, y, width, view, l);
        else if (l.type === 'glyphs') drawGlyphs(ctx, y, width, view, l, hits);
        else drawGenes(ctx, y, width, view, l, hits, selectedGene);
        y += heights[i] + LAYER_GAP;
    });
    return hits;
}

export const totalHeight = (heights: number[]): number => RULER_H + LAYER_GAP + heights.reduce((s, h) => s + h + LAYER_GAP, 0);
