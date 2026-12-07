// Builds a `VcdFile` from a binary waveform dump (FST, GHW) the way `VcdParser` builds it from
// text: the same scope tree, the same per-id change lists, so the viewer draws either alike.

import { boundedCount } from '../../Common/parseLimits';
import { MAX_SCOPE_DEPTH, MAX_VAR_WIDTH, VcdError, type Timescale, type VcdFile, type VcdScope, type VcdVar, type Wave, type WaveKind } from './vcdParser';

/** Ceiling on stored changes across all signals (the same as the text parser's). */
const MAX_WAVE_CHANGES = 12_000_000;

const UNITS = [['s', 1], ['ms', 1e-3], ['us', 1e-6], ['ns', 1e-9], ['ps', 1e-12], ['fs', 1e-15]] as const;

/** 10^exponent seconds as a VCD timescale (1, 10 or 100 of a unit), or null past a femtosecond. */
export function timescaleFromExponent(exponent: number): Timescale | null {
    if (!Number.isInteger(exponent) || exponent > 0 || exponent < -17) return null;
    const unitExp = Math.floor(exponent / 3) * 3;
    const u = UNITS[-unitExp / 3];
    const mag = 10 ** (exponent - unitExp);
    return { mag, unit: u[0], seconds: mag * u[1] };
}

export class WaveBuilder {
    readonly file: VcdFile;
    private stack: VcdScope[];
    private skipped = 0;
    private waves = new Map<string, Wave>();

    constructor() {
        const root: VcdScope = { name: '', type: 'root', path: '', parent: null, scopes: [], vars: [] };
        this.stack = [root];
        this.file = { date: '', version: '', timescale: null, root, vars: [], waves: this.waves, startTime: 0, endTime: 0, changeCount: 0, truncated: null };
    }

    openScope(name: string, type: string) {
        if (this.stack.length > MAX_SCOPE_DEPTH) { this.skipped++; return; }
        const parent = this.stack[this.stack.length - 1];
        const scope: VcdScope = { name, type, path: parent.path ? `${parent.path}.${name}` : name, parent, scopes: [], vars: [] };
        parent.scopes.push(scope);
        this.stack.push(scope);
    }

    closeScope() {
        if (this.skipped > 0) this.skipped--;
        else if (this.stack.length > 1) this.stack.pop();
    }

    /** Declare a variable. `id` is what several aliases share: they then share one change list. */
    addVar(type: string, width: number, id: string, rawName: string, kind: WaveKind) {
        let name = rawName, range = '';
        const b = name.indexOf('[');
        if (b > 0 && name.endsWith(']')) {
            range = name.slice(b).replace(/\s+/g, '');
            name = name.slice(0, b).trimEnd();
        }
        const w = Math.max(1, boundedCount(width, Infinity, MAX_VAR_WIDTH));
        const scope = this.stack[this.stack.length - 1];
        const v: VcdVar = { index: this.file.vars.length, type, width: w, id, name, range, scope };
        this.file.vars.push(v);
        scope.vars.push(v);
        if (!this.waves.has(id)) {
            const cap = 16;
            this.waves.set(id, { id, kind, width: w, n: 0, times: new Float64Array(cap), bits: kind === 'bit' ? new Uint8Array(cap) : null, vals: kind === 'bit' ? null : [] });
        }
    }

    hasWave(id: string): boolean {
        return this.waves.has(id);
    }

    wave(id: string): Wave | undefined {
        return this.waves.get(id);
    }

    /** Append a change. Returns false once the change ceiling is reached (the file is then marked truncated). */
    push(w: Wave, time: number, value: string | number): boolean {
        const f = this.file;
        if (f.changeCount >= MAX_WAVE_CHANGES) { f.truncated = 'changes'; return false; }
        if (w.n === w.times.length) {
            const cap = w.times.length * 2;
            const t = new Float64Array(cap);
            t.set(w.times);
            w.times = t;
            if (w.bits) {
                const bb = new Uint8Array(cap);
                bb.set(w.bits);
                w.bits = bb;
            }
        }
        w.times[w.n] = time;
        if (w.bits) w.bits[w.n] = typeof value === 'number' ? value : (value.charCodeAt(value.length - 1) || 120);
        else w.vals!.push(String(value));
        w.n++;
        f.changeCount++;
        return true;
    }

    /** Trim the growth slack and set the time span; throws `NO_SIGNALS` for an empty design. */
    finish(startTime: number, endTime: number): VcdFile {
        const f = this.file;
        if (f.vars.length === 0) throw new VcdError('NO_SIGNALS');
        let end = endTime;
        for (const w of this.waves.values()) {
            if (w.n) end = Math.max(end, w.times[w.n - 1]);
            w.times = w.times.slice(0, w.n);
            if (w.bits) w.bits = w.bits.slice(0, w.n);
        }
        f.startTime = startTime;
        f.endTime = Math.max(end, startTime);
        return f;
    }
}
