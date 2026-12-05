import { gunzipSync } from 'fflate';
import { FormatError, asArray, asRecord, decodeUtf8, isGzip, num, str } from './model';

// Profiles as one call tree: V8's .cpuprofile and .heapprofile (JSON) and
// pprof's profile.proto (gzip-wrapped protobuf, read with the small reader
// below). Every format ends as the same tree of function nodes with a self and
// a total value, so the flame graph and the function table do not know which
// file they are drawing.

export interface Func { name: string; file: string; line: number }

export interface FNode {
    /** Index into `funcs`; -1 for the synthetic root of a pprof profile. */
    fn: number;
    self: number;
    total: number;
    kids: FNode[];
    /** Only while building. */
    idx?: Map<number, FNode>;
}

export type ProfileUnit = 'ns' | 'us' | 'ms' | 's' | 'bytes' | 'count';

export interface Profile {
    /** `samples/count` for a pprof sample type; '' when the file has one view. */
    label: string;
    unit: ProfileUnit;
    /** The unit as the file spells it, when it is not one of the known ones. */
    unitName: string;
    funcs: Func[];
    root: FNode;
    total: number;
}

export interface ProfileSet {
    profiles: Profile[];
    defaultIndex: number;
    /** i18n keys under `preview.devArtifact.note`. */
    notes: string[];
    /** Facts of the capture: [key under `preview.devArtifact.sum`, value]. */
    summary: Array<[string, string]>;
}

/** Bytes of a profile read at most (a profile is parsed on the main thread). */
export const MAX_PROFILE_BYTES = 96 * 1024 * 1024;
/** Samples a pprof file may contribute; the rest are dropped with a note. */
const MAX_PPROF_SAMPLES = 600_000;
const MAX_NODES = 1_500_000;

class FuncTable {
    funcs: Func[] = [];
    private readonly index = new Map<string, number>();
    get(name: string, file: string, line: number, key = `${name}\u0000${file}\u0000${line}`): number {
        let i = this.index.get(key);
        if (i === undefined) {
            i = this.funcs.length;
            this.funcs.push({ name, file, line });
            this.index.set(key, i);
        }
        return i;
    }
}

const newNode = (fn: number): FNode => ({ fn, self: 0, total: 0, kids: [] });

/** Sort children by total (largest first) and drop the build maps, without recursion. */
function finish(root: FNode): void {
    const stack = [root];
    while (stack.length) {
        const n = stack.pop()!;
        delete n.idx;
        if (n.kids.length > 1) n.kids.sort((a, b) => b.total - a.total);
        for (const k of n.kids) stack.push(k);
    }
}

/** Node totals from selfs, children first (an explicit order, so a deep tree does not overflow the stack). */
function sumTotals(root: FNode): void {
    const order: FNode[] = [];
    const stack = [root];
    while (stack.length) {
        const n = stack.pop()!;
        order.push(n);
        for (const k of n.kids) stack.push(k);
    }
    for (let i = order.length - 1; i >= 0; i--) {
        const n = order[i];
        let t = n.self;
        for (const k of n.kids) t += k.total;
        n.total = t;
    }
}

interface CallFrame { functionName?: unknown; url?: unknown; lineNumber?: unknown; columnNumber?: unknown }

function frameFunc(table: FuncTable, f: CallFrame): number {
    const name = str(f.functionName) || '(anonymous)';
    const file = str(f.url);
    const line0 = typeof f.lineNumber === 'number' ? f.lineNumber : -1;
    const col = typeof f.columnNumber === 'number' ? f.columnNumber : -1;
    return table.get(name, file, line0 >= 0 ? line0 + 1 : 0, `${name}\u0000${file}\u0000${line0}\u0000${col}`);
}

function cpuProfile(json: Record<string, unknown>): Profile {
    const table = new FuncTable();
    const rawNodes = asArray(json.nodes);
    if (rawNodes.length > MAX_NODES) throw new FormatError('tooBig');
    const byId = new Map<number, FNode>();
    const rec: Array<Record<string, unknown>> = [];
    for (const r of rawNodes) {
        const o = asRecord(r);
        if (!o || typeof o.id !== 'number') continue;
        const node = newNode(frameFunc(table, asRecord(o.callFrame) ?? o));
        byId.set(o.id, node);
        rec.push(o);
    }
    if (byId.size === 0) throw new FormatError('empty');
    const hasParent = new Set<FNode>();
    for (const o of rec) {
        const node = byId.get(o.id as number)!;
        for (const c of asArray(o.children)) {
            const child = typeof c === 'number' ? byId.get(c) : undefined;
            if (child && child !== node && !hasParent.has(child)) { node.kids.push(child); hasParent.add(child); }
        }
        if (typeof o.parent === 'number') {
            const p = byId.get(o.parent);
            if (p && p !== node && !hasParent.has(node)) { p.kids.push(node); hasParent.add(node); }
        }
    }
    const roots = [...byId.values()].filter(n => !hasParent.has(n));
    let root: FNode;
    if (roots.length === 1) root = roots[0];
    else { root = newNode(-1); root.kids = roots; }

    // Weights: the time between a sample and the next one when the file has
    // them, else the hit counts.
    const samples = asArray(json.samples);
    const deltas = asArray(json.timeDeltas);
    let unit: ProfileUnit = 'count';
    if (samples.length > 0 && deltas.length >= samples.length) {
        unit = 'us';
        for (let i = 0; i < samples.length; i++) {
            const node = typeof samples[i] === 'number' ? byId.get(samples[i] as number) : undefined;
            if (!node) continue;
            const next = deltas[i + 1] ?? deltas[i];
            node.self += Math.max(0, num(next));
        }
    } else if (samples.length > 0 && asArray(json.timestamps).length >= samples.length) {
        unit = 'us';
        const ts = asArray(json.timestamps);
        for (let i = 0; i < samples.length; i++) {
            const node = typeof samples[i] === 'number' ? byId.get(samples[i] as number) : undefined;
            if (node) node.self += Math.max(0, num(ts[i + 1] ?? ts[i]) - num(ts[i]));
        }
    } else {
        for (const o of rec) byId.get(o.id as number)!.self = Math.max(0, num(o.hitCount));
    }
    sumTotals(root);
    finish(root);
    return { label: '', unit, unitName: unit === 'count' ? 'samples' : '', funcs: table.funcs, root, total: root.total };
}

/** `.heapprofile` and the old `head` form of a cpuprofile: a nested tree, self per node. */
function nestedProfile(json: Record<string, unknown>, selfKey: 'selfSize' | 'hitCount'): Profile {
    const table = new FuncTable();
    const head = asRecord(json.head);
    if (!head) throw new FormatError('empty');
    const make = (o: Record<string, unknown>): FNode => {
        const node = newNode(frameFunc(table, asRecord(o.callFrame) ?? o));
        node.self = Math.max(0, num(o[selfKey]));
        return node;
    };
    const root = make(head);
    const stack: Array<[FNode, Record<string, unknown>]> = [[root, head]];
    let count = 0;
    while (stack.length) {
        const [node, o] = stack.pop()!;
        for (const c of asArray(o.children)) {
            const co = asRecord(c);
            if (!co) continue;
            if (++count > MAX_NODES) throw new FormatError('tooBig');
            const child = make(co);
            node.kids.push(child);
            stack.push([child, co]);
        }
    }
    sumTotals(root);
    finish(root);
    const bytes = selfKey === 'selfSize';
    return { label: '', unit: bytes ? 'bytes' : 'count', unitName: bytes ? '' : 'samples', funcs: table.funcs, root, total: root.total };
}

// ───────────────────────── protobuf (profile.proto) ─────────────────────────

type FieldFn = (field: number, wire: number, value: number, start: number, end: number) => void;

function varintAt(b: Uint8Array, p: number): [number, number] {
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 10; i++) {
        if (p >= b.length) throw new FormatError('truncated');
        const byte = b[p++];
        result += (byte & 0x7f) * mul;
        if (byte < 0x80) return [result, p];
        mul *= 128;
    }
    throw new FormatError('badVarint');
}

function forEachField(b: Uint8Array, start: number, end: number, fn: FieldFn): void {
    let p = start;
    while (p < end) {
        const [tag, p1] = varintAt(b, p);
        p = p1;
        const field = Math.floor(tag / 8);
        const wire = tag % 8;
        if (wire === 0) {
            const [v, p2] = varintAt(b, p);
            p = p2;
            fn(field, 0, v, 0, 0);
        } else if (wire === 2) {
            const [len, p2] = varintAt(b, p);
            if (p2 + len > end) throw new FormatError('truncated');
            fn(field, 2, 0, p2, p2 + len);
            p = p2 + len;
        } else if (wire === 1) { p += 8; fn(field, 1, 0, 0, 0); }
        else if (wire === 5) { p += 4; fn(field, 5, 0, 0, 0); }
        else throw new FormatError('badWire');
        if (p > end) throw new FormatError('truncated');
    }
}

function packed(b: Uint8Array, s: number, e: number): number[] {
    const out: number[] = [];
    let p = s;
    while (p < e) { const [v, np] = varintAt(b, p); out.push(v); p = np; }
    return out;
}

const UNIT_NAMES: Record<string, ProfileUnit> = {
    nanoseconds: 'ns', microseconds: 'us', milliseconds: 'ms', seconds: 's', bytes: 'bytes', count: 'count',
};

interface PprofLocation { lines: Array<[number, number]>; address: number }

function pprof(b: Uint8Array): ProfileSet {
    const stringRanges: Array<[number, number]> = [];
    const sampleTypes: Array<[number, number]> = [];
    const samples: Array<{ locs: number[]; values: number[] }> = [];
    const locations = new Map<number, PprofLocation>();
    const functions = new Map<number, { name: number; file: number; line: number }>();
    let defaultType = 0;
    let duration = 0;
    let timeNanos = 0;
    let truncatedSamples = false;
    forEachField(b, 0, b.length, (field, wire, v, s, e) => {
        if (field === 6 && wire === 2) stringRanges.push([s, e]);
        else if (field === 1 && wire === 2) {
            let type = 0; let unit = 0;
            forEachField(b, s, e, (f, w, x) => { if (w === 0 && f === 1) type = x; else if (w === 0 && f === 2) unit = x; });
            sampleTypes.push([type, unit]);
        } else if (field === 2 && wire === 2) {
            if (samples.length >= MAX_PPROF_SAMPLES) { truncatedSamples = true; return; }
            const locs: number[] = []; const values: number[] = [];
            forEachField(b, s, e, (f, w, x, ps, pe) => {
                if (f === 1) { if (w === 2) locs.push(...packed(b, ps, pe)); else locs.push(x); }
                else if (f === 2) { if (w === 2) values.push(...packed(b, ps, pe)); else values.push(x); }
            });
            samples.push({ locs, values });
        } else if (field === 4 && wire === 2) {
            let id = 0; let address = 0; const lines: Array<[number, number]> = [];
            forEachField(b, s, e, (f, w, x, ps, pe) => {
                if (f === 1 && w === 0) id = x;
                else if (f === 3 && w === 0) address = x;
                else if (f === 4 && w === 2) {
                    let fid = 0; let line = 0;
                    forEachField(b, ps, pe, (lf, lw, lx) => { if (lw === 0 && lf === 1) fid = lx; else if (lw === 0 && lf === 2) line = lx; });
                    lines.push([fid, line]);
                }
            });
            locations.set(id, { lines, address });
        } else if (field === 5 && wire === 2) {
            let id = 0; let name = 0; let file = 0; let line = 0;
            forEachField(b, s, e, (f, w, x) => {
                if (w !== 0) return;
                if (f === 1) id = x; else if (f === 2) name = x; else if (f === 4) file = x; else if (f === 5) line = x;
            });
            functions.set(id, { name, file, line });
        } else if (field === 14 && wire === 0) defaultType = v;
        else if (field === 10 && wire === 0) duration = v;
        else if (field === 9 && wire === 0) timeNanos = v;
    });
    if (sampleTypes.length === 0) throw new FormatError('notProfile');
    const decoder = new TextDecoder();
    const strCache = new Map<number, string>();
    const text = (i: number): string => {
        let s = strCache.get(i);
        if (s === undefined) {
            const r = stringRanges[i];
            s = r ? decoder.decode(b.subarray(r[0], r[1])) : '';
            strCache.set(i, s);
        }
        return s;
    };

    const table = new FuncTable();
    // Each location as the frames it stands for, innermost (callee) first.
    const frames = new Map<number, number[]>();
    const framesOf = (id: number): number[] => {
        let f = frames.get(id);
        if (f) return f;
        f = [];
        const loc = locations.get(id);
        if (loc && loc.lines.length > 0) {
            for (const [fid, line] of loc.lines) {
                const fn = functions.get(fid);
                const name = fn ? text(fn.name) : '';
                f.push(table.get(name || `func#${fid}`, fn ? text(fn.file) : '', line || (fn?.line ?? 0)));
            }
        } else {
            const addr = loc?.address ?? 0;
            f.push(table.get(`0x${addr.toString(16)}`, '', 0));
        }
        frames.set(id, f);
        return f;
    };

    const builders = sampleTypes.map(() => ({ root: newNode(-1) }));
    const rootName = table.get('all', '', 0);
    for (const b0 of builders) b0.root.fn = rootName;
    for (const sample of samples) {
        const stack: number[] = [];
        for (let i = sample.locs.length - 1; i >= 0; i--) {
            const f = framesOf(sample.locs[i]);
            for (let k = f.length - 1; k >= 0; k--) stack.push(f[k]);
        }
        for (let t = 0; t < builders.length; t++) {
            const value = sample.values[t] ?? 0;
            if (!value) continue;
            let node = builders[t].root;
            node.total += value;
            for (const fn of stack) {
                if (!node.idx) node.idx = new Map();
                let child = node.idx.get(fn);
                if (!child) { child = newNode(fn); node.idx.set(fn, child); node.kids.push(child); }
                child.total += value;
                node = child;
            }
            node.self += value;
        }
    }
    const profiles: Profile[] = sampleTypes.map(([ti, ui], t) => {
        finish(builders[t].root);
        const unitName = text(ui);
        const unit = UNIT_NAMES[unitName] ?? 'count';
        return {
            label: `${text(ti)}/${unitName}`,
            unit,
            unitName: UNIT_NAMES[unitName] ? '' : unitName,
            funcs: table.funcs,
            root: builders[t].root,
            total: builders[t].root.total,
        };
    });
    let defaultIndex = sampleTypes.findIndex(([ti]) => ti === defaultType);
    if (defaultIndex < 0) defaultIndex = sampleTypes.length - 1;
    const summary: Array<[string, string]> = [['samples', String(samples.length)]];
    if (duration > 0) summary.push(['duration', `${(duration / 1e9).toFixed(2)} s`]);
    if (timeNanos > 0) summary.push(['captured', new Date(timeNanos / 1e6).toISOString()]);
    return { profiles, defaultIndex, notes: truncatedSamples ? ['samplesCut'] : [], summary };
}

function oneProfile(p: Profile, summary: Array<[string, string]> = []): ProfileSet {
    return { profiles: [p], defaultIndex: 0, notes: [], summary };
}

/** Whether `bytes` could be a JSON profile or a pprof one; decides nothing about which. */
export function parseProfile(input: Uint8Array): ProfileSet {
    let bytes = input;
    if (isGzip(bytes)) {
        try { bytes = gunzipSync(bytes); } catch { throw new FormatError('gzip'); }
    }
    if (bytes.length === 0) throw new FormatError('empty');
    let i = 0;
    while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x0a || bytes[i] === 0x0d || bytes[i] === 0x09)) i++;
    if (bytes[i] === 0x7b) {
        let json: Record<string, unknown> | null;
        try { json = asRecord(JSON.parse(decodeUtf8(bytes))); } catch { throw new FormatError('json'); }
        if (!json) throw new FormatError('json');
        const summary: Array<[string, string]> = [];
        if (typeof json.startTime === 'number' && typeof json.endTime === 'number') {
            summary.push(['duration', `${((json.endTime - json.startTime) / 1e6).toFixed(2)} s`]);
        }
        if (Array.isArray(json.nodes)) {
            const p = cpuProfile(json);
            summary.push(['nodes', String(asArray(json.nodes).length)], ['samples', String(asArray(json.samples).length)]);
            return oneProfile(p, summary);
        }
        const head = asRecord(json.head);
        if (head) {
            const heap = 'selfSize' in head || Array.isArray(json.samples) && asRecord(asArray(json.samples)[0])?.size !== undefined;
            return oneProfile(nestedProfile(json, heap ? 'selfSize' : 'hitCount'), summary);
        }
        throw new FormatError('notProfile');
    }
    try {
        return pprof(bytes);
    } catch (e) {
        throw e instanceof FormatError ? new FormatError('notProfile') : e;
    }
}

export interface FuncStat { fn: number; self: number; total: number }

/** Per-function self and total. A function that calls itself is counted once per stack in `total`. */
export function functionStats(profile: Profile): FuncStat[] {
    const n = profile.funcs.length;
    const self = new Float64Array(n);
    const total = new Float64Array(n);
    const open = new Int32Array(n);
    // Events: a node is entered, then its children, then it is left.
    const stack: Array<[FNode, boolean]> = [[profile.root, false]];
    while (stack.length) {
        const [node, leaving] = stack.pop()!;
        const f = node.fn;
        if (leaving) { if (f >= 0) open[f]--; continue; }
        if (f >= 0) {
            self[f] += node.self;
            if (open[f] === 0) total[f] += node.total;
            open[f]++;
        }
        stack.push([node, true]);
        for (const k of node.kids) stack.push([k, false]);
    }
    const out: FuncStat[] = [];
    for (let f = 0; f < n; f++) if (total[f] > 0 || self[f] > 0) out.push({ fn: f, self: self[f], total: total[f] });
    return out;
}
