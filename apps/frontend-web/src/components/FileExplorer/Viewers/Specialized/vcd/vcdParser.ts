// Value Change Dump (IEEE 1364-2005 §18) reader.
//
// One pass over the text with a hand-rolled whitespace tokenizer: a VCD is a
// flat stream of blank-separated tokens, and a regex per line is what makes
// the naive reader crawl on a 50 MB dump. The parser is resumable (`step`) so
// the viewer can feed it in slices and keep the tab responsive; `parseVcd` is
// the one-shot form the tests use.
//
// Storage is per id code, not per variable: several `$var`s may share one id
// (aliases - the same net seen from two scopes), and they then share one
// change list. Times are a growable Float64Array; a 1-bit signal keeps its
// values as one char code per change (Uint8Array), wider ones keep the bit
// string as written.

import { boundedCount } from '../../Common/parseLimits';

export type WaveKind = 'bit' | 'vec' | 'real';

export interface Wave {
    id: string;
    kind: WaveKind;
    width: number;
    n: number;
    times: Float64Array;
    /** kind 'bit': char code of the value (lower-cased: 0 1 x z u w l h -). */
    bits: Uint8Array | null;
    /** kind 'vec' / 'real': the value token as written, without its b/r prefix. */
    vals: string[] | null;
}

export interface VcdScope {
    name: string;
    type: string;
    /** Dot-joined path from the root, '' for the root itself. */
    path: string;
    parent: VcdScope | null;
    scopes: VcdScope[];
    vars: VcdVar[];
}

export interface VcdVar {
    index: number;
    type: string;
    width: number;
    id: string;
    /** Reference name without the bit range. */
    name: string;
    /** Bit range as declared, e.g. "[7:0]", or ''. */
    range: string;
    scope: VcdScope;
}

export interface Timescale {
    /** 1, 10 or 100. */
    mag: number;
    /** s ms us ns ps fs */
    unit: string;
    /** Seconds per tick. */
    seconds: number;
}

/** Deepest `$scope` nesting kept; a design is a few dozen levels deep, at most. */
export const MAX_SCOPE_DEPTH = 128;

/**
 * Widest `$var` kept. Real buses are at most a few thousand bits; the width a
 * file declares is only ever a number it wrote (SE-11), so it is cut here and
 * the formatter and the row labels never see more.
 */
export const MAX_VAR_WIDTH = 65_536;

export interface VcdFile {
    date: string;
    version: string;
    timescale: Timescale | null;
    root: VcdScope;
    vars: VcdVar[];
    waves: Map<string, Wave>;
    startTime: number;
    endTime: number;
    changeCount: number;
    /** Why the body stopped early, if it did. */
    truncated: 'changes' | null;
}

export class VcdError extends Error {
    constructor(public code: 'NOT_VCD' | 'NO_SIGNALS' | 'BAD_HEADER', detail?: string) {
        super(detail ? `${code}: ${detail}` : code);
    }
}

export const UNIT_SECONDS: Readonly<Record<string, number>> = {
    s: 1, ms: 1e-3, us: 1e-6, ns: 1e-9, ps: 1e-12, fs: 1e-15,
};

/** "1 ns", "1ns", "10ps", " 100 us " -> Timescale; null when unreadable. */
export function parseTimescale(text: string): Timescale | null {
    const m = /^\s*(1|10|100)\s*(s|ms|us|µs|ns|ps|fs)\s*$/i.exec(text);
    if (!m) return null;
    const mag = Number(m[1]);
    let unit = m[2].toLowerCase();
    if (unit === 'µs') unit = 'us';
    return { mag, unit, seconds: mag * UNIT_SECONDS[unit] };
}

/** The first var whose kind decides how an id code is stored. */
function kindOf(type: string, width: number): WaveKind {
    const t = type.toLowerCase();
    if (t === 'real' || t === 'realtime' || t === 'shortreal') return 'real';
    if (t === 'string') return 'real'; // stored as raw text, shown as written
    return width === 1 ? 'bit' : 'vec';
}

function newWave(id: string, kind: WaveKind, width: number): Wave {
    const cap = 16;
    return {
        id, kind, width, n: 0,
        times: new Float64Array(cap),
        bits: kind === 'bit' ? new Uint8Array(cap) : null,
        vals: kind === 'bit' ? null : [],
    };
}

function grow(w: Wave) {
    const cap = w.times.length * 2;
    const t = new Float64Array(cap);
    t.set(w.times);
    w.times = t;
    if (w.bits) {
        const b = new Uint8Array(cap);
        b.set(w.bits);
        w.bits = b;
    }
}

const isScalarCode = (c: number) =>
    c === 48 || c === 49 || // 0 1
    c === 120 || c === 88 || c === 122 || c === 90 || // x X z Z
    c === 117 || c === 85 || c === 119 || c === 87 || // u U w W
    c === 108 || c === 76 || c === 104 || c === 72 || // l L h H
    c === 45; // -

const lower = (c: number) => (c >= 65 && c <= 90 ? c + 32 : c);

/** Default ceiling on stored changes across all signals. */
export const MAX_CHANGES = 12_000_000;

export interface ParserOptions {
    maxChanges?: number;
    /** Characters to consume per `step()` call. */
    chunk?: number;
}

export class VcdParser {
    private s: string;
    private i = 0;
    private len: number;
    private inBody = false;
    private done = false;
    private time = 0;
    private seenTime = false;
    private maxChanges: number;
    private chunk: number;
    private stack: VcdScope[];
    /** `$scope`s past `MAX_SCOPE_DEPTH` whose `$upscope` has not come yet. */
    private skippedScopes = 0;
    readonly file: VcdFile;

    constructor(text: string, opts: ParserOptions = {}) {
        this.s = text;
        this.len = text.length;
        this.maxChanges = opts.maxChanges ?? MAX_CHANGES;
        this.chunk = opts.chunk ?? 4_000_000;
        const root: VcdScope = { name: '', type: 'root', path: '', parent: null, scopes: [], vars: [] };
        this.stack = [root];
        this.file = {
            date: '', version: '', timescale: null, root, vars: [], waves: new Map(),
            startTime: 0, endTime: 0, changeCount: 0, truncated: null,
        };
        // A VCD opens with a `$` keyword (possibly after a BOM / blank lines).
        let k = 0;
        if (text.charCodeAt(0) === 0xfeff) k = 1;
        while (k < this.len && text.charCodeAt(k) <= 32) k++;
        if (k >= this.len || text.charCodeAt(k) !== 36 /* $ */) throw new VcdError('NOT_VCD');
        this.i = k;
    }

    /** Fraction of the text consumed so far. */
    get progress(): number {
        return this.len ? this.i / this.len : 1;
    }

    private tok(): string | null {
        const s = this.s;
        let i = this.i;
        const len = this.len;
        while (i < len && s.charCodeAt(i) <= 32) i++;
        if (i >= len) { this.i = i; return null; }
        const start = i;
        while (i < len && s.charCodeAt(i) > 32) i++;
        this.i = i;
        return s.slice(start, i);
    }

    /** Tokens up to (not including) the next `$end`. */
    private untilEnd(): string[] {
        const out: string[] = [];
        for (;;) {
            const t = this.tok();
            if (t === null || t === '$end') return out;
            out.push(t);
        }
    }

    /** Raw text up to the next `$end`, trimmed. */
    private textUntilEnd(): string {
        const start = this.i;
        let k = start;
        for (;;) {
            k = this.s.indexOf('$end', k);
            if (k < 0) { this.i = this.len; return this.s.slice(start).trim(); }
            const after = this.s.charCodeAt(k + 4);
            if (Number.isNaN(after) || after <= 32) break;
            k += 4;
        }
        this.i = k + 4;
        return this.s.slice(start, k).trim();
    }

    private header(kw: string) {
        switch (kw) {
            case '$date': this.file.date = this.textUntilEnd(); return;
            case '$version': this.file.version = this.textUntilEnd(); return;
            case '$timescale': this.file.timescale = parseTimescale(this.textUntilEnd()); return;
            case '$comment': this.textUntilEnd(); return;
            case '$scope': {
                const a = this.untilEnd();
                // Past the depth limit a scope is not kept: what is declared in
                // it goes to the deepest scope that was, and its `$upscope`
                // is matched against the count (SD-85).
                if (this.stack.length > MAX_SCOPE_DEPTH) { this.skippedScopes++; return; }
                const parent = this.stack[this.stack.length - 1];
                const name = a[1] ?? a[0] ?? '?';
                const scope: VcdScope = {
                    name, type: a.length > 1 ? a[0] : 'module',
                    path: parent.path ? `${parent.path}.${name}` : name,
                    parent, scopes: [], vars: [],
                };
                parent.scopes.push(scope);
                this.stack.push(scope);
                return;
            }
            case '$upscope':
                this.untilEnd();
                if (this.skippedScopes > 0) this.skippedScopes--;
                else if (this.stack.length > 1) this.stack.pop();
                return;
            case '$var': {
                const a = this.untilEnd();
                if (a.length < 4) return;
                const [type, sizeTok, id] = a;
                const width = Math.max(1, boundedCount(Number.parseInt(sizeTok, 10), Infinity, MAX_VAR_WIDTH));
                let name = a.slice(3).join(' ');
                let range = '';
                const b = name.indexOf('[');
                if (b > 0 && name.endsWith(']')) {
                    range = name.slice(b).replace(/\s+/g, '');
                    name = name.slice(0, b).trimEnd();
                }
                const scope = this.stack[this.stack.length - 1];
                const v: VcdVar = { index: this.file.vars.length, type, width, id, name, range, scope };
                this.file.vars.push(v);
                scope.vars.push(v);
                if (!this.file.waves.has(id)) this.file.waves.set(id, newWave(id, kindOf(type, width), width));
                return;
            }
            case '$enddefinitions':
                this.untilEnd();
                this.inBody = true;
                return;
            default:
                // $attrbegin and other tool extensions.
                this.untilEnd();
        }
    }

    private push(w: Wave, bit: number, val: string | null) {
        const f = this.file;
        if (f.changeCount >= this.maxChanges) {
            f.truncated = 'changes';
            this.done = true;
            return;
        }
        if (w.n === w.times.length) grow(w);
        w.times[w.n] = this.time;
        if (w.bits) {
            // A 1-bit signal written as a vector ("b1 !"): keep its last bit.
            w.bits[w.n] = val === null ? bit : lower(val.charCodeAt(val.length - 1) || 120);
        } else {
            w.vals!.push(val === null ? String.fromCharCode(bit) : val);
        }
        w.n++;
        f.changeCount++;
    }

    /** Consume one slice. Returns true once the whole text is read. */
    step(): boolean {
        if (this.done) return true;
        const stopAt = Math.min(this.len, this.i + this.chunk);
        const waves = this.file.waves;
        while (this.i < stopAt && !this.done) {
            const t = this.tok();
            if (t === null) break;
            const c = t.charCodeAt(0);
            if (!this.inBody) {
                if (c === 36) this.header(t);
                continue;
            }
            if (c === 35 /* # */) {
                let v = Number(t.slice(1));
                if (!Number.isFinite(v)) continue;
                if (this.seenTime && v < this.time) v = this.time; // keep lists sorted
                if (!this.seenTime) { this.file.startTime = v; this.seenTime = true; }
                this.time = v;
                continue;
            }
            if (isScalarCode(c)) {
                const w = waves.get(t.slice(1));
                if (w) this.push(w, lower(c), null);
                continue;
            }
            if (c === 98 || c === 66 || c === 114 || c === 82 || c === 115 || c === 83) { // b B r R s S
                const id = this.tok();
                if (id === null) break;
                const w = waves.get(id);
                if (w) this.push(w, 0, t.slice(1));
                continue;
            }
            if (c === 36) {
                // $dumpvars / $dumpall / $dumpon / $dumpoff open a block of
                // ordinary value changes; their $end is just skipped.
                if (t === '$comment') this.textUntilEnd();
                continue;
            }
            // anything else: ignore the token
        }
        if (this.i >= this.len || this.done) this.finish();
        return this.done;
    }

    private finish() {
        this.done = true;
        const f = this.file;
        if (!this.inBody && f.vars.length === 0) throw new VcdError('NOT_VCD');
        if (f.vars.length === 0) throw new VcdError('NO_SIGNALS');
        let end = this.time;
        for (const w of f.waves.values()) {
            if (w.n) end = Math.max(end, w.times[w.n - 1]);
            // Trim the doubling slack.
            w.times = w.times.slice(0, w.n);
            if (w.bits) w.bits = w.bits.slice(0, w.n);
        }
        if (!this.seenTime) f.startTime = 0;
        f.endTime = Math.max(end, f.startTime);
    }
}

export function parseVcd(text: string, opts?: ParserOptions): VcdFile {
    const p = new VcdParser(text, opts);
    while (!p.step()) { /* keep going */ }
    return p.file;
}

/** Largest i with times[i] <= t, or -1. */
export function indexAt(w: Wave, t: number): number {
    let lo = 0, hi = w.n; // first index with times > t
    const a = w.times;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (a[mid] <= t) lo = mid + 1; else hi = mid;
    }
    return lo - 1;
}

/** The raw value (bit char, bit string or real text) of change i. */
export function rawValue(w: Wave, i: number): string {
    if (i < 0 || i >= w.n) return '';
    return w.bits ? String.fromCharCode(w.bits[i]) : w.vals![i];
}

export function valueAt(w: Wave, t: number): string | null {
    const i = indexAt(w, t);
    return i < 0 ? null : rawValue(w, i);
}

/** Full dotted name of a var, with its range. */
export function varPath(v: VcdVar): string {
    const base = v.scope.path ? `${v.scope.path}.${v.name}` : v.name;
    return base + v.range;
}

/** Number of vars in a scope and everything under it. */
export function countVars(s: VcdScope): number {
    // An explicit stack: a chain of scopes as long as the file allows would
    // run a recursive count off the call stack (SD-85).
    let n = 0;
    const todo: VcdScope[] = [s];
    for (let scope = todo.pop(); scope; scope = todo.pop()) {
        n += scope.vars.length;
        for (const c of scope.scopes) todo.push(c);
    }
    return n;
}
