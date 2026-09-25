// Glue between the capture index and the React view: a bounded summary
// cache for the rows on screen, chunked background scans (statistics,
// display filter) that yield to the event loop, and the small formatters
// the table needs. No React in here.

import { firstTimed, linktypeName, packetData, packetLinktype, relTime, type Capture } from './capture';
import { dissect, summarize, type Field, type Layer, type Summary } from './dissect';

const CACHE_LIMIT = 4000;

export class CaptureSession {
    readonly t0: number;
    readonly nsPrecision: boolean;
    private cache = new Map<number, Summary>();

    constructor(readonly cap: Capture, readonly bytes: Uint8Array) {
        this.t0 = firstTimed(cap);
        this.nsPrecision = cap.nanosecond || cap.interfaces.some(i => (i.tsresol.base === 10 && i.tsresol.exp > 6) || (i.tsresol.base === 2 && i.tsresol.exp > 20));
    }

    /** Summary for the list (cached; the cache is dropped wholesale when full). */
    summary(i: number): Summary {
        let s = this.cache.get(i);
        if (!s) {
            s = this.summaryUncached(i);
            if (this.cache.size >= CACHE_LIMIT) this.cache.clear();
            this.cache.set(i, s);
        }
        return s;
    }

    summaryUncached(i: number): Summary {
        return summarize(packetData(this.cap, this.bytes, i), packetLinktype(this.cap, i), this.cap.origlen[i]);
    }

    detail(i: number): { summary: Summary; layers: Layer[]; data: Uint8Array } {
        const c = this.cap;
        const data = packetData(c, this.bytes, i);
        const lt = packetLinktype(c, i);
        const r = dissect(data, lt, true, c.origlen[i]);
        // The frame layer's fields come from the capture file, not the bytes.
        const frame = r.layers[0];
        if (frame && frame.key === 'frame') {
            const itf = c.interfaces[c.iface[i]];
            const f = (label: string): Field => ({ label, off: 0, len: 0 });
            const timed = !Number.isNaN(c.tsSec[i]);
            frame.title = `Frame ${i + 1}: ${c.origlen[i]} bytes on wire, ${c.caplen[i]} bytes captured`;
            frame.fields.unshift(
                f(`Interface: ${c.iface[i]}${itf?.name ? ` (${itf.name})` : ''}`),
                f(`Encapsulation type: ${linktypeName(lt)} (${lt})`),
                ...(timed ? [
                    f(`Arrival Time: ${absTime(c.tsSec[i], c.tsNs[i], true)}`),
                    f(`Epoch Arrival Time: ${c.tsSec[i]}.${String(c.tsNs[i]).padStart(9, '0')}`),
                    f(`Time since first frame: ${this.rel(i).toFixed(9)} seconds`),
                    ...(i > 0 && !Number.isNaN(c.tsSec[i - 1]) ? [f(`Time delta from previous frame: ${relTime(c, i, i - 1).toFixed(9)} seconds`)] : []),
                ] : [f('Arrival Time: (not recorded)')]),
                f(`Frame Number: ${i + 1}`),
                f(`Frame Length: ${c.origlen[i]} bytes`),
                f(`Capture Length: ${c.caplen[i]} bytes`),
                f(`Protocols in frame: ${r.summary.stack.join(':')}`),
                ...(c.comments.get(i) ?? []).map(t => f(`Comment: ${t}`)),
            );
        }
        return { ...r, data };
    }

    rel(i: number): number {
        return relTime(this.cap, i, this.t0);
    }

    duration(): number {
        const c = this.cap;
        let last = NaN;
        for (let i = c.count - 1; i >= 0; i--) if (!Number.isNaN(c.tsSec[i])) { last = i; break; }
        return Number.isNaN(last) ? 0 : Math.max(0, this.rel(last));
    }

    timeText(i: number, mode: 'rel' | 'abs'): string {
        const c = this.cap;
        if (Number.isNaN(c.tsSec[i])) return '—';
        if (mode === 'rel') return this.rel(i).toFixed(this.nsPrecision ? 9 : 6);
        return absTime(c.tsSec[i], c.tsNs[i], this.nsPrecision);
    }
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Local wall-clock time with sub-second digits (µs, or ns when captured so). */
export function absTime(sec: number, ns: number, nsDigits: boolean): string {
    const d = new Date(sec * 1000);
    if (Number.isNaN(d.getTime())) return String(sec);
    const frac = nsDigits ? pad(ns, 9) : pad(Math.floor(ns / 1000), 6);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${frac}`;
}

export interface ScanHandlers {
    onProgress?: (done: number, total: number) => void;
    onDone: () => void;
}

/**
 * Visit packets [0, total) in time slices of ~`budgetMs`, yielding to the
 * event loop between slices so scrolling and typing stay responsive.
 * Returns a cancel function.
 */
export function scanChunked(total: number, visit: (i: number) => void, h: ScanHandlers, budgetMs = 12): () => void {
    let i = 0;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const step = () => {
        timer = null;
        if (cancelled) return;
        const until = performance.now() + budgetMs;
        while (i < total) {
            visit(i++);
            if ((i & 63) === 0 && performance.now() > until) break;
        }
        if (cancelled) return;
        h.onProgress?.(i, total);
        if (i >= total) h.onDone();
        else timer = setTimeout(step, 0);
    };
    timer = setTimeout(step, 0);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
}

// ───────────────────────── tree helpers ─────────────────────────

/** A node of the protocol tree addressed by path: [layer, field, child, ...]. */
export type TreePath = number[];
export const pathKey = (p: TreePath) => p.join('.');

export function nodeAt(layers: Layer[], path: TreePath): { off: number; len: number } | null {
    const l = layers[path[0]];
    if (!l) return null;
    let cur: { off: number; len: number; children?: Field[] } = { off: l.off, len: l.len, children: l.fields };
    for (let k = 1; k < path.length; k++) {
        const next = cur.children?.[path[k]];
        if (!next) return null;
        cur = next;
    }
    return { off: cur.off, len: cur.len };
}

/** The narrowest tree node whose byte range covers `off` (hex → tree click). */
export function deepestAt(layers: Layer[], off: number): TreePath | null {
    let best: TreePath | null = null;
    let bestLen = Infinity;
    const walk = (fs: Field[], prefix: TreePath) => {
        fs.forEach((f, i) => {
            const p = [...prefix, i];
            if (f.len > 0 && off >= f.off && off < f.off + f.len && f.len <= bestLen) { best = p; bestLen = f.len; }
            if (f.children) walk(f.children, p);
        });
    };
    layers.forEach((l, li) => {
        if (l.len > 0 && off >= l.off && off < l.off + l.len && l.len < bestLen) { best = [li]; bestLen = l.len; }
        walk(l.fields, [li]);
    });
    return best;
}

/** Group digits: 1234567 → "1,234,567". */
export const fmtInt = (n: number): string => n.toLocaleString('en-US');

export const fmtBytes = (n: number): string => {
    if (n < 1024) return `${Math.round(n)} B`;
    const u = ['KiB', 'MiB', 'GiB', 'TiB'];
    let v = n / 1024, k = 0;
    while (v >= 1024 && k < u.length - 1) { v /= 1024; k++; }
    return `${v.toFixed(v < 10 ? 2 : 1)} ${u[k]}`;
};
