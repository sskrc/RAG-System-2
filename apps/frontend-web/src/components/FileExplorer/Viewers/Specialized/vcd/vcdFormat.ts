// Value and time formatting for the VCD viewer. Pure, so the tests can pin
// the radix rules (x/z nibbles, sign extension, widths past 2^53).

import { UNIT_SECONDS, valueAt, type Timescale, type Wave, type WaveKind } from './vcdParser';

/**
 * Most bits one label formats. A label is a few dozen characters wide on
 * screen; the low bits are the ones shown, and a longer value is marked with
 * a leading `…` (SE-11). The parser cuts the declared width at MAX_VAR_WIDTH,
 * but a value token can be as long as the file, so this bound is the one the
 * work per label rests on.
 */
export const MAX_FORMAT_BITS = 4096;

/**
 * Most characters of a real or string value one label formats. A string value
 * is a token of any length (a `$var string` is shown as written), so it is cut
 * here, with a trailing `…`, before it is parsed or measured (SE-11).
 */
export const MAX_FORMAT_CHARS = 256;

export type Radix = 'hex' | 'bin' | 'dec' | 'sdec';

/** Unknown-ish states that are not z: x, u, w, -. */
const isUnknown = (ch: string) => ch === 'x' || ch === 'u' || ch === 'w' || ch === '-';

/**
 * Normalise a vector value to `width` bits: lower-case, map l/h to 0/1, and
 * left-extend the way §18.2.1 says (0 for a leading 0/1, otherwise the
 * leading x or z itself). Longer values keep their low `width` bits.
 */
export function extendBits(raw: string, width: number): string {
    // Only the low `width` bits survive, so the rest is not worth lower-casing.
    let b = (raw.length > width && width > 0 ? raw.slice(raw.length - width) : raw).toLowerCase();
    if (/[lh]/.test(b)) b = b.replace(/l/g, '0').replace(/h/g, '1');
    if (b.length === 0) return 'x'.repeat(Math.max(1, width));
    if (b.length < width) {
        const lead = b[0] === 'x' || b[0] === 'z' ? b[0] : '0';
        b = lead.repeat(width - b.length) + b;
    } else if (b.length > width && width > 0) {
        b = b.slice(b.length - width);
    }
    return b;
}

/** Classification used for colouring: '0'/'1' for bits, 'x', 'z' or 'v' (valid data). */
export function valueClass(kind: WaveKind, raw: string): '0' | '1' | 'x' | 'z' | 'v' {
    if (kind === 'real') return 'v';
    // The colour follows what the label shows: the low MAX_FORMAT_BITS bits.
    const b = (raw.length > MAX_FORMAT_BITS ? raw.slice(raw.length - MAX_FORMAT_BITS) : raw).toLowerCase();
    if (kind === 'bit' || b.length === 1) {
        const c = b[b.length - 1];
        if (c === '1' || c === 'h') return kind === 'bit' ? '1' : 'v';
        if (c === '0' || c === 'l') return kind === 'bit' ? '0' : 'v';
        if (c === 'z') return 'z';
        return 'x';
    }
    let z = 0, x = 0;
    for (let i = 0; i < b.length; i++) {
        const c = b[i];
        if (c === 'z') z++;
        else if (isUnknown(c)) x++;
    }
    if (x) return 'x';
    if (z === b.length) return 'z';
    if (z) return 'x';
    return 'v';
}

function nibble(bits: string): string {
    let x = 0, z = 0;
    for (const c of bits) { if (c === 'z') z++; else if (isUnknown(c)) x++; }
    if (!x && !z) return Number.parseInt(bits, 2).toString(16);
    if (x === bits.length) return 'x';
    if (z === bits.length) return 'z';
    return x ? 'X' : 'Z';
}

export function formatBits(raw: string, width: number, radix: Radix): string {
    // A wider value shows its low MAX_FORMAT_BITS bits behind a `…`.
    const cut = width > MAX_FORMAT_BITS;
    const b = extendBits(raw, cut ? MAX_FORMAT_BITS : width);
    const mark = cut ? '…' : '';
    if (radix === 'bin') return mark + b;
    if (radix === 'hex') {
        // Low nibble first, then one join: prepending to a string per nibble is quadratic.
        const nibbles: string[] = [];
        for (let end = b.length; end > 0; end -= 4) nibbles.push(nibble(b.slice(Math.max(0, end - 4), end)));
        return mark + nibbles.reverse().join('');
    }
    // Decimal: any non-binary bit makes the whole value unknown.
    if (!/^[01]+$/.test(b)) return /^z+$/.test(b) ? 'z' : 'x';
    const signed = radix === 'sdec' && b[0] === '1';
    if (b.length <= 52) {
        const u = Number.parseInt(b, 2);
        return mark + String(signed ? u - 2 ** b.length : u);
    }
    const u = BigInt('0b' + b);
    return mark + (signed ? u - (1n << BigInt(b.length)) : u).toString();
}

export function formatReal(raw: string): string {
    if (raw.length > MAX_FORMAT_CHARS) return raw.slice(0, MAX_FORMAT_CHARS) + '…';
    const v = Number(raw);
    if (!Number.isFinite(v)) return raw;
    if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
    const s = v.toPrecision(6);
    return s.includes('e') ? s : s.replace(/\.?0+$/, '');
}

/** What the viewer prints for a value. */
export function formatValue(kind: WaveKind, width: number, raw: string, radix: Radix): string {
    if (kind === 'real') return formatReal(raw);
    if (kind === 'bit') {
        const c = raw.toLowerCase();
        return c === 'h' ? '1' : c === 'l' ? '0' : c;
    }
    return formatBits(raw, width, radix);
}

/* ─────────────────────────── time ─────────────────────────── */

const UNITS = ['s', 'ms', 'us', 'ns', 'ps', 'fs'] as const;
const UNIT_LABEL: Record<string, string> = { s: 's', ms: 'ms', us: 'µs', ns: 'ns', ps: 'ps', fs: 'fs' };

/** A 1-2-5 step, in ticks, at least `minTicks` long. */
/**
 * The rows of a list `count` long that a window `viewH` px tall, scrolled to
 * `scrollTop`, shows, plus `overscan` rows on each side. `[from, to)`.
 */
export function rowWindow(scrollTop: number, viewH: number, count: number, rowH: number, overscan = 16): [number, number] {
    const from = Math.min(count, Math.max(0, Math.floor(scrollTop / rowH) - overscan));
    const to = Math.max(from, Math.min(count, Math.ceil((scrollTop + viewH) / rowH) + overscan));
    return [from, to];
}

/**
 * The value labels of the rows in `[from, to)`; the others are empty. The
 * list can hold a thousand rows (MAX_VISIBLE) and every cursor move or radix
 * change used to format all of them, though only a screenful can be seen (47f).
 */
export function rowValues(
    rows: ReadonlyArray<{ v: { width: number }; wave: Wave }>,
    from: number, to: number, cursor: number | null, radix: Radix,
): string[] {
    return rows.map((r, i) => {
        if (cursor === null || i < from || i >= to) return '';
        const raw = valueAt(r.wave, cursor);
        return raw === null ? '' : formatValue(r.wave.kind, r.v.width, raw, radix);
    });
}

export function niceStep(minTicks: number): number {
    if (!(minTicks > 0)) return 1;
    const p = 10 ** Math.floor(Math.log10(minTicks));
    for (const m of [1, 2, 5, 10]) if (m * p >= minTicks) return m * p;
    return 10 * p;
}

export interface TimeUnit { unit: string; label: string; /** ticks per unit */ perUnit: number; decimals: number }

/**
 * The unit ruler labels are written in, for a given step between labels: the
 * largest unit in which one step is still at least 0.1, so 500 ps steps read
 * 0, 0.5, 1, 1.5 ns. Without a timescale the ticks are printed bare.
 */
export function pickUnit(ts: Timescale | null, stepTicks: number): TimeUnit {
    if (!ts) {
        return { unit: '', label: '', perUnit: 1, decimals: Math.max(0, -Math.floor(Math.log10(stepTicks) + 1e-9)) };
    }
    const stepSec = stepTicks * ts.seconds;
    let unit: string = 'fs';
    for (const u of UNITS) {
        if (stepSec / UNIT_SECONDS[u] >= 0.1 - 1e-12) { unit = u; break; }
    }
    const perUnit = UNIT_SECONDS[unit] / ts.seconds;
    const stepInUnit = stepTicks / perUnit;
    const decimals = Math.max(0, Math.min(6, -Math.floor(Math.log10(stepInUnit) + 1e-9)));
    return { unit, label: UNIT_LABEL[unit], perUnit, decimals };
}

export function formatTimeIn(ticks: number, u: TimeUnit): string {
    const v = ticks / u.perUnit;
    const s = v.toFixed(u.decimals);
    return u.label ? `${s} ${u.label}` : s;
}

/**
 * A single time on its own (the cursor, the end of the dump): the largest
 * unit that keeps the integer part non-zero, up to 4 decimals trimmed.
 */
export function formatTime(ticks: number, ts: Timescale | null): string {
    if (!ts) return trimNum(ticks);
    const sec = ticks * ts.seconds;
    let unit: string = ts.unit;
    if (sec !== 0) {
        for (const u of UNITS) {
            if (Math.abs(sec) / UNIT_SECONDS[u] >= 1 - 1e-9) { unit = u; break; }
            unit = u;
        }
    }
    // Never go finer than the timescale's own unit.
    if (UNITS.indexOf(unit as (typeof UNITS)[number]) > UNITS.indexOf(ts.unit as (typeof UNITS)[number])) unit = ts.unit;
    return `${trimNum(sec / UNIT_SECONDS[unit])} ${UNIT_LABEL[unit]}`;
}

function trimNum(v: number): string {
    if (Number.isInteger(v)) return String(v);
    return v.toFixed(4).replace(/\.?0+$/, '');
}

export function formatTimescale(ts: Timescale | null): string {
    return ts ? `${ts.mag} ${UNIT_LABEL[ts.unit]}` : '';
}
