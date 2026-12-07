import { FormatError, decodeUtf8 } from './model';
import { isJfr } from '../devForensic/jfr';
import { readJfrStacks } from '../devForensic/jfrReader';
import { parseProfile, type FNode, type Func, type Profile, type ProfileSet, type ProfileUnit } from './profile';

// Profiles that come as stacks rather than as a V8 or pprof tree (Q13): the
// "folded" text of Brendan Gregg's FlameGraph scripts, speedscope's JSON, and
// the perf.data file `perf record` writes. All end in the same call tree as the
// formats in profile.ts, so the flame graph and the function table are shared.

const MAX_SAMPLES = 600_000;
const MAX_NODES = 1_500_000;

class Funcs {
    list: Func[] = [];
    private readonly index = new Map<string, number>();
    get(name: string, file = '', line = 0): number {
        const key = `${name}\u0000${file}\u0000${line}`;
        let i = this.index.get(key);
        if (i === undefined) {
            i = this.list.length;
            this.list.push({ name, file, line });
            this.index.set(key, i);
        }
        return i;
    }
}

/** A tree being built by adding stacks (root first); `kids` are found through a map per node. */
class TreeBuilder {
    readonly root: FNode = { fn: -1, self: 0, total: 0, kids: [], idx: new Map() };
    nodes = 1;
    full = false;
    add(stack: readonly number[], value: number): void {
        let node = this.root;
        for (const fn of stack) {
            let next = node.idx!.get(fn);
            if (!next) {
                if (this.nodes >= MAX_NODES) { this.full = true; break; }
                next = { fn, self: 0, total: 0, kids: [], idx: new Map() };
                node.idx!.set(fn, next);
                node.kids.push(next);
                this.nodes++;
            }
            node = next;
        }
        node.self += value;
    }
    /** Totals from selfs and kids sorted by size, without recursion. */
    finish(): FNode {
        const order: FNode[] = [];
        const stack = [this.root];
        while (stack.length) {
            const n = stack.pop()!;
            order.push(n);
            delete n.idx;
            for (const k of n.kids) stack.push(k);
        }
        for (let i = order.length - 1; i >= 0; i--) {
            const n = order[i];
            n.total = n.self;
            for (const k of n.kids) n.total += k.total;
            if (n.kids.length > 1) n.kids.sort((a, b) => b.total - a.total);
        }
        return this.root;
    }
}

const profileOf = (label: string, unit: ProfileUnit, funcs: Funcs, tree: TreeBuilder, unitName = ''): Profile => {
    const root = tree.finish();
    return { label, unit, unitName, funcs: funcs.list, root, total: root.total };
};

// --- folded stacks ---------------------------------------------------------

function parseFolded(bytes: Uint8Array): ProfileSet {
    const funcs = new Funcs();
    const tree = new TreeBuilder();
    let lines = 0;
    let samples = 0;
    for (const raw of decodeUtf8(bytes).split('\n')) {
        const line = raw.trimEnd();
        if (line === '' || line.startsWith('#')) continue;
        const sp = line.lastIndexOf(' ');
        const value = sp < 0 ? NaN : Number(line.slice(sp + 1));
        if (!Number.isFinite(value) || value < 0) continue;
        tree.add(line.slice(0, sp).trim().split(';').map(f => funcs.get(f)), value);
        samples += value;
        if (++lines >= MAX_SAMPLES) break;
    }
    if (lines === 0) throw new FormatError('notProfile');
    const p = profileOf('', 'count', funcs, tree, 'samples');
    return {
        profiles: [p],
        defaultIndex: 0,
        notes: lines >= MAX_SAMPLES || tree.full ? ['samplesCut'] : [],
        summary: [['samples', String(Math.round(samples))], ['nodes', String(tree.nodes)]],
    };
}

// --- speedscope --------------------------------------------------------------

const SPEEDSCOPE_UNITS: Record<string, ProfileUnit> = {
    nanoseconds: 'ns', microseconds: 'us', milliseconds: 'ms', seconds: 's', bytes: 'bytes', none: 'count',
};

const rec = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function parseSpeedscope(json: Record<string, unknown>): ProfileSet {
    const frames = arr(rec(json.shared)?.frames).map(f => rec(f) ?? {});
    const funcs = new Funcs();
    const fnOf = frames.map(f => funcs.get(String(f.name ?? '?'), typeof f.file === 'string' ? f.file : '', typeof f.line === 'number' ? f.line : 0));
    const map = (i: unknown): number => (typeof i === 'number' && fnOf[i] !== undefined ? fnOf[i] : funcs.get('?'));
    const profiles: Profile[] = [];
    let cut = false;
    for (const raw of arr(json.profiles)) {
        const p = rec(raw);
        if (!p) continue;
        const unit = SPEEDSCOPE_UNITS[String(p.unit ?? 'none')] ?? 'count';
        const tree = new TreeBuilder();
        if (p.type === 'sampled') {
            const samples = arr(p.samples);
            const weights = arr(p.weights);
            const n = Math.min(samples.length, MAX_SAMPLES);
            cut ||= samples.length > MAX_SAMPLES;
            for (let i = 0; i < n; i++) {
                const w = typeof weights[i] === 'number' ? (weights[i] as number) : 1;
                tree.add(arr(samples[i]).map(map), w);
            }
        } else if (p.type === 'evented') {
            // Time between two events belongs to whatever is on top of the stack then.
            const open: number[] = [];
            let last = typeof p.startValue === 'number' ? p.startValue : 0;
            const events = arr(p.events);
            cut ||= events.length > MAX_SAMPLES;
            for (const e of events.slice(0, MAX_SAMPLES)) {
                const ev = rec(e);
                if (!ev || typeof ev.at !== 'number') continue;
                if (open.length > 0 && ev.at > last) tree.add(open, ev.at - last);
                last = ev.at;
                if (ev.type === 'O') open.push(map(ev.frame));
                else if (ev.type === 'C') open.pop();
            }
            if (open.length > 0 && typeof p.endValue === 'number' && p.endValue > last) tree.add(open, p.endValue - last);
        } else continue;
        profiles.push(profileOf(String(p.name ?? ''), unit, funcs, tree));
    }
    if (profiles.length === 0) throw new FormatError('notProfile');
    const active = typeof json.activeProfileIndex === 'number' ? json.activeProfileIndex : 0;
    const summary: Array<[string, string]> = [['frames', String(frames.length)], ['profiles', String(profiles.length)]];
    if (typeof json.name === 'string' && json.name) summary.unshift(['name', json.name]);
    return { profiles, defaultIndex: active >= 0 && active < profiles.length ? active : 0, notes: cut ? ['samplesCut'] : [], summary };
}

// --- perf.data ---------------------------------------------------------------

const PERF_MAGIC = [0x50, 0x45, 0x52, 0x46, 0x49, 0x4c, 0x45, 0x32]; // PERFILE2

const isPerfData = (b: Uint8Array): boolean => b.length >= 104 && PERF_MAGIC.every((c, i) => b[i] === c);

interface Mapping { start: number; end: number; pgoff: number; name: string }

const SOFTWARE_EVENTS = ['cpu-clock', 'task-clock', 'page-faults', 'context-switches', 'cpu-migrations', 'minor-faults', 'major-faults'];
const HARDWARE_EVENTS = ['cycles', 'instructions', 'cache-references', 'cache-misses', 'branches', 'branch-misses', 'bus-cycles'];

function parsePerf(bytes: Uint8Array): ProfileSet {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u64 = (o: number): number => v.getUint32(o, true) + v.getUint32(o + 4, true) * 4294967296;
    const attrSize = u64(16);
    const attrsOff = u64(24);
    const attrsLen = u64(32);
    const dataOff = u64(40);
    const dataLen = u64(48);
    if (attrSize < 48 || attrsOff + attrSize > bytes.length || attrsLen < attrSize) throw new FormatError('notPerf');
    const sampleType = u64(attrsOff + 24);
    const type = v.getUint32(attrsOff, true);
    const config = u64(attrsOff + 8);
    const eventName = type === 1 && config < SOFTWARE_EVENTS.length ? SOFTWARE_EVENTS[config]
        : type === 0 && config < HARDWARE_EVENTS.length ? HARDWARE_EVENTS[config]
            : `${type}:0x${config.toString(16)}`;
    const attrCount = Math.floor(attrsLen / attrSize);
    const funcs = new Funcs();
    const tree = new TreeBuilder();
    const maps = new Map<number, Mapping[]>();
    const comms = new Map<number, string>();
    const cache = new Map<string, number>();
    const text = (o: number, end: number): string => {
        let e = o;
        while (e < end && bytes[e] !== 0) e++;
        return decodeUtf8(bytes.subarray(o, e));
    };
    const resolve = (pid: number, ip: number, kernel: boolean): number => {
        const key = `${pid}:${ip}`;
        let fn = cache.get(key);
        if (fn !== undefined) return fn;
        if (kernel) fn = funcs.get(`[kernel] 0x${ip.toString(16)}`);
        else {
            const m = (maps.get(pid) ?? []).find(x => ip >= x.start && ip < x.end);
            const base = m ? m.name.split('/').pop() || m.name : '';
            fn = funcs.get(m ? `${base}+0x${(ip - m.start + m.pgoff).toString(16)}` : `0x${ip.toString(16)}`, m?.name ?? '');
        }
        cache.set(key, fn);
        return fn;
    };
    const end = Math.min(bytes.length, dataOff + dataLen);
    let p = dataOff;
    let samples = 0;
    let cut = false;
    const pids = new Set<number>();
    const bit = (n: number) => (sampleType & (2 ** n)) !== 0;
    // Fields before the call chain, in the order perf writes them.
    while (p + 8 <= end) {
        const rtype = v.getUint32(p, true);
        const misc = v.getUint16(p + 4, true);
        const size = v.getUint16(p + 6, true);
        if (size < 8 || p + size > end) break;
        const body = p + 8;
        const rend = p + size;
        if ((rtype === 1 || rtype === 10) && size >= 8 + 32) {
            const pid = v.getUint32(body, true);
            const start = u64(body + 8);
            const len = u64(body + 16);
            const pgoff = u64(body + 24);
            const nameAt = rtype === 1 ? body + 32 : body + 32 + 4 + 4 + 8 + 8 + 4 + 4;
            const m: Mapping = { start, end: start + len, pgoff, name: text(nameAt, rend) };
            const list = maps.get(pid) ?? [];
            list.push(m);
            maps.set(pid, list);
        } else if (rtype === 3 && size >= 8 + 8) {
            comms.set(v.getUint32(body, true), text(body + 8, rend));
        } else if (rtype === 9) {
            if (samples >= MAX_SAMPLES) { cut = true; break; }
            let o = body;
            if (bit(16)) o += 8;
            let ip = 0;
            if (bit(0)) { ip = u64(o); o += 8; }
            let pid = 0;
            if (bit(1)) { pid = v.getUint32(o, true); o += 8; }
            if (bit(2)) o += 8;
            if (bit(3)) o += 8;
            if (bit(6)) o += 8;
            if (bit(9)) o += 8;
            if (bit(7)) o += 8;
            let period = 1;
            if (bit(8)) { period = u64(o); o += 8; }
            const kernelMode = (misc & 7) === 1;
            const chain: number[] = [];
            if (bit(5) && !bit(4) && o + 8 <= rend) {
                const nr = Math.min(u64(o), Math.floor((rend - o - 8) / 8));
                o += 8;
                for (let i = 0; i < nr; i++) {
                    const a = u64(o + i * 8);
                    // PERF_CONTEXT_* markers (>= -4096) say kernel/user, they are not addresses.
                    if (a >= 18446744073709547520) continue;
                    chain.push(resolve(pid, a, i === 0 && kernelMode));
                }
                chain.reverse();
            }
            if (chain.length === 0) chain.push(resolve(pid, ip, kernelMode));
            const comm = comms.get(pid);
            tree.add(comm ? [funcs.get(`${comm} (${pid})`), ...chain] : chain, period || 1);
            pids.add(pid);
            samples++;
        }
        p += size;
    }
    if (samples === 0) throw new FormatError('notProfile');
    const profile = profileOf(eventName, type === 1 && config <= 1 ? 'ns' : 'count', funcs, tree, 'events');
    return {
        profiles: [profile],
        defaultIndex: 0,
        notes: ['perfNoSymbols', ...(cut || tree.full ? ['samplesCut'] : []), ...(attrCount > 1 ? ['perfFirstEvent'] : [])],
        summary: [['events', eventName], ['samples', String(samples)], ['processes', String(pids.size)]],
    };
}

// --- Java Flight Recorder ---------------------------------------------------

function parseJfrProfile(bytes: Uint8Array): ProfileSet {
    const jfr = readJfrStacks(bytes);
    const profiles: Profile[] = [];
    let cut = jfr.cut;
    for (const ev of jfr.profiles) {
        const funcs = new Funcs();
        const tree = new TreeBuilder();
        for (const s of ev.stacks) tree.add(s.frames.map(f => funcs.get(f)), s.value);
        cut = cut || tree.full;
        profiles.push(profileOf(ev.name, ev.unit, funcs, tree, 'samples'));
    }
    if (profiles.length === 0) throw new FormatError('jfrNoStacks');
    const exec = profiles.findIndex(p => p.label === 'jdk.ExecutionSample');
    const samples = jfr.profiles.reduce((n, p) => n + p.events, 0);
    return {
        profiles,
        defaultIndex: exec >= 0 ? exec : 0,
        notes: cut ? ['samplesCut'] : [],
        summary: [
            ['version', jfr.version],
            ['duration', `${(jfr.durationNs / 1e9).toFixed(2)} s`],
            ['events', String(jfr.events)],
            ['samples', String(samples)],
        ],
    };
}

/** Pick the reader by the file name and the head, then fall back to profile.ts's formats. */
export function parseProfileFile(bytes: Uint8Array, filename: string): ProfileSet {
    const name = filename.toLowerCase();
    if (isPerfData(bytes)) return parsePerf(bytes);
    if (isJfr(bytes)) return parseJfrProfile(bytes);
    if (/\.folded$/.test(name)) return parseFolded(bytes);
    let i = 0;
    while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x0a || bytes[i] === 0x0d || bytes[i] === 0x09)) i++;
    if (bytes[i] === 0x7b && /speedscope/i.test(decodeUtf8(bytes.subarray(i, i + 400)))) {
        let json: Record<string, unknown> | null = null;
        try { json = rec(JSON.parse(decodeUtf8(bytes))); } catch { throw new FormatError('json'); }
        if (json && Array.isArray(json.profiles)) return parseSpeedscope(json);
    }
    return parseProfile(bytes);
}
