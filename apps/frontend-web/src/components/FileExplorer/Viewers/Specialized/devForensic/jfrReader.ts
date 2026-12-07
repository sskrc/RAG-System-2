// The stack traces of a Java Flight Recorder file, for the flame graph.
//
// A chunk is a 68-byte header (all big endian), then a run of events, each
// `size, type, fields...`. Type 0 is the metadata event (a string table and a
// tree of `class` elements: the event types and the structures their fields
// use); type 1 is a checkpoint (constant pools: a table per class id, key ->
// value). An event's fields come in the order the metadata lists them; a field
// marked `constantPool` is only a key into the pool of its class. Integers are
// LEB128-style when the header's feature bit says so (always, in practice).
//
// Every chunk is read on its own (its metadata and pools are its own), and the
// stacks of the events that carry one are summed per event type and per stack.

const MAX_STACK_EVENTS = 1_500_000;
const MAX_CLASSES = 100_000;
const MAX_POOL_ENTRIES = 3_000_000;
const MAX_DEPTH = 32;

interface Field { name: string; cls: number; cp: boolean; dim: number }
interface Cls { id: number; name: string; superType: string; fields: Field[] }
interface Ref { ref: number; key: number }
type Val = number | boolean | string | null | Ref | Val[] | { [k: string]: Val };

const isRef = (v: Val | undefined): v is Ref => !!v && typeof v === 'object' && !Array.isArray(v) && 'ref' in v && 'key' in v && typeof (v as Ref).ref === 'number';

class Cur {
    p: number;
    constructor(readonly b: Uint8Array, p: number, readonly compressed: boolean) {
        this.p = p;
    }
    private need(n: number): void {
        if (this.p + n > this.b.length) throw new Error('jfr: cut short');
    }
    u8(): number {
        this.need(1);
        return this.b[this.p++];
    }
    private fixed(n: number): number {
        this.need(n);
        let v = 0;
        for (let i = 0; i < n; i++) v = v * 256 + this.b[this.p++];
        return v;
    }
    /** A short, char, int or long. */
    int(width = 8): number {
        if (!this.compressed) return this.fixed(width);
        let r = 0;
        for (let i = 0; i < 9; i++) {
            const c = this.u8();
            if (i === 8) return r + c * 2 ** 56;
            r += (c & 0x7f) * 2 ** (7 * i);
            if (!(c & 0x80)) return r;
        }
        return r;
    }
    f32(): number {
        this.need(4);
        const v = new DataView(this.b.buffer, this.b.byteOffset + this.p, 4).getFloat32(0);
        this.p += 4;
        return v;
    }
    f64(): number {
        this.need(8);
        const v = new DataView(this.b.buffer, this.b.byteOffset + this.p, 8).getFloat64(0);
        this.p += 8;
        return v;
    }
    bytes(n: number): Uint8Array {
        if (n < 0) throw new Error('jfr: corrupt');
        this.need(n);
        const out = this.b.subarray(this.p, this.p + n);
        this.p += n;
        return out;
    }
}

/** The classes of a chunk's metadata event, with their fields. */
function readClasses(c: Cur): Map<number, Cls> {
    c.int(); // size
    c.int(); // type 0
    c.int(); // start
    c.int(); // duration
    c.int(); // metadata id
    const count = Math.min(c.int(4), 1_000_000);
    const strings: string[] = [];
    const utf8 = new TextDecoder();
    const latin1 = new TextDecoder('latin1');
    for (let i = 0; i < count; i++) {
        const enc = c.u8();
        if (enc === 3) strings.push(utf8.decode(c.bytes(c.int(4))));
        else if (enc === 5) strings.push(latin1.decode(c.bytes(c.int(4))));
        else if (enc === 4) {
            const n = c.int(4);
            let s = '';
            for (let k = 0; k < n; k++) s += String.fromCharCode(c.int(2));
            strings.push(s);
        } else strings.push('');
    }
    const classes = new Map<number, Cls>();
    let budget = 2_000_000;
    const element = (depth: number, owner: Cls | null): void => {
        if (depth > 12 || budget-- <= 0) throw new Error('jfr: metadata');
        const name = strings[c.int(4)] ?? '';
        const na = c.int(4);
        const attrs = new Map<string, string>();
        for (let i = 0; i < na; i++) {
            const k = strings[c.int(4)] ?? '';
            attrs.set(k, strings[c.int(4)] ?? '');
        }
        let here = owner;
        if (name === 'class') {
            if (classes.size >= MAX_CLASSES) throw new Error('jfr: metadata');
            here = { id: Number(attrs.get('id')), name: attrs.get('name') ?? '', superType: attrs.get('superType') ?? '', fields: [] };
            classes.set(here.id, here);
        } else if (name === 'field' && owner) {
            owner.fields.push({
                name: attrs.get('name') ?? '',
                cls: Number(attrs.get('class')),
                cp: attrs.get('constantPool') === 'true',
                dim: Number(attrs.get('dimension') ?? 0) || 0,
            });
        }
        const nc = c.int(4);
        // a field's own children are annotations; only a class owns fields
        for (let i = 0; i < nc; i++) element(depth + 1, name === 'class' ? here : name === 'field' ? null : owner);
    };
    element(0, null);
    return classes;
}

interface JfrStacks {
    /** The event type, e.g. `jdk.ExecutionSample`. */
    name: string;
    unit: 'count' | 'bytes' | 'ns';
    /** Frames root first (`pkg.Class.method`), and the summed value. */
    stacks: Array<{ frames: string[]; value: number }>;
    events: number;
}

interface JfrRead {
    version: string;
    chunks: number;
    events: number;
    durationNs: number;
    profiles: JfrStacks[];
    /** The event cap was reached. */
    cut: boolean;
}

const BYTES_FIELDS = ['weight', 'allocationSize'];

export function readJfrStacks(b: Uint8Array): JfrRead {
    const hv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const u64 = (o: number): number => hv.getUint32(o) * 4294967296 + hv.getUint32(o + 4);
    const out: JfrRead = { version: `${hv.getUint16(4)}.${hv.getUint16(6)}`, chunks: 0, events: 0, durationNs: 0, profiles: [], cut: false };
    const stackIds = new Map<string, number>();
    const stackList: string[][] = [];
    const byType = new Map<string, { n: number; w: number; d: number; hasBytes: boolean; stacks: Map<number, { n: number; w: number; d: number }> }>();
    let stackEvents = 0;

    let base = 0;
    while (base + 68 <= b.length && b[base] === 0x46 && b[base + 1] === 0x4c && b[base + 2] === 0x52 && out.chunks < 10_000) {
        out.chunks++;
        const size = u64(base + 8);
        const metaOff = u64(base + 24);
        const ticksPerSecond = u64(base + 56) || 1_000_000_000;
        const compressed = (hv.getUint32(base + 64) & 1) === 1;
        out.durationNs += u64(base + 40);
        const end = Math.min(b.length, base + (size || b.length));
        let classes = new Map<number, Cls>();
        try { classes = readClasses(new Cur(b, base + metaOff, compressed)); } catch { /* without metadata nothing in this chunk can be read */ }
        const stringClass = [...classes.values()].find(c => c.name === 'java.lang.String')?.id ?? -1;
        const pools = new Map<number, Map<number, Val>>();

        const cur = new Cur(b, base + 68, compressed);
        const readString = (): Val => {
            const enc = cur.u8();
            switch (enc) {
                case 0: return null;
                case 1: return '';
                case 2: return { ref: stringClass, key: cur.int() };
                case 3: return new TextDecoder().decode(cur.bytes(cur.int(4)));
                case 4: {
                    const n = cur.int(4);
                    let s = '';
                    for (let k = 0; k < n; k++) s += String.fromCharCode(cur.int(2));
                    return s;
                }
                case 5: return new TextDecoder('latin1').decode(cur.bytes(cur.int(4)));
                default: throw new Error('jfr: corrupt');
            }
        };
        const readOne = (clsId: number, cp: boolean, depth: number): Val => {
            if (cp) return { ref: clsId, key: cur.int() };
            const c = classes.get(clsId);
            if (!c || depth > MAX_DEPTH) throw new Error('jfr: corrupt');
            switch (c.name) {
                case 'boolean': return cur.u8() !== 0;
                case 'byte': return cur.u8();
                case 'char': return String.fromCharCode(cur.int(2));
                case 'short': return cur.int(2);
                case 'int': return cur.int(4);
                case 'long': return cur.int(8);
                case 'float': return cur.f32();
                case 'double': return cur.f64();
                case 'java.lang.String': return readString();
                default: return readFields(c, depth + 1);
            }
        };
        const readFields = (c: Cls, depth: number): Val => {
            const o: { [k: string]: Val } = {};
            for (const f of c.fields) {
                if (f.dim > 0) {
                    const n = cur.int(4);
                    if (n < 0 || n > 1_000_000) throw new Error('jfr: corrupt');
                    const arr: Val[] = [];
                    for (let i = 0; i < n; i++) arr.push(readOne(f.cls, f.cp, depth));
                    o[f.name] = arr;
                } else o[f.name] = readOne(f.cls, f.cp, depth);
            }
            return o;
        };

        // Pass 1: the checkpoints (constant pools).
        const events: Array<{ at: number; end: number; type: number }> = [];
        let p = base + 68;
        let poolEntries = 0;
        while (p < end) {
            cur.p = p;
            const len = cur.int(4);
            if (len <= 0 || p + len > b.length) break;
            const type = cur.int();
            if (type === 1) {
                try {
                    cur.int(); cur.int(); cur.int(); // start, duration, delta
                    cur.u8(); // checkpoint type mask
                    const nPools = cur.int(4);
                    for (let i = 0; i < nPools; i++) {
                        const clsId = cur.int();
                        const n = cur.int(4);
                        let pool = pools.get(clsId);
                        if (!pool) { pool = new Map(); pools.set(clsId, pool); }
                        for (let k = 0; k < n; k++) {
                            if (++poolEntries > MAX_POOL_ENTRIES) throw new Error('jfr: too many constants');
                            const key = cur.int();
                            pool.set(key, readOne(clsId, false, 0));
                        }
                    }
                } catch { /* a damaged checkpoint keeps what was read */ }
            } else if (type > 1) events.push({ at: p, end: p + len, type });
            out.events++;
            p += len;
        }

        // Names behind references.
        const deref = (v: Val | undefined, hops = 0): Val | undefined => {
            let cur2 = v;
            for (let i = 0; i < 8 && isRef(cur2); i++) cur2 = pools.get(cur2.ref)?.get(cur2.key);
            return hops > 8 ? undefined : cur2;
        };
        const text = (v: Val | undefined): string => {
            const d = deref(v);
            if (typeof d === 'string') return d;
            if (d && typeof d === 'object' && !Array.isArray(d) && !isRef(d)) return text((d as { string?: Val }).string);
            return '';
        };
        const frameNames = new Map<string, string>();
        const frameName = (method: Val | undefined): string => {
            const k = isRef(method) ? `${method.ref}:${method.key}` : '';
            const hit = k ? frameNames.get(k) : undefined;
            if (hit !== undefined) return hit;
            const m = deref(method) as { type?: Val; name?: Val } | undefined;
            const klass = deref(m?.type) as { name?: Val } | undefined;
            const cn = text(klass?.name).replace(/\//g, '.');
            const mn = text(m?.name);
            const name = cn || mn ? `${cn}${cn && mn ? '.' : ''}${mn}` : '?';
            if (k) frameNames.set(k, name);
            return name;
        };
        const stackIdOf = new Map<string, number>();
        const resolveStack = (v: Val | undefined): number => {
            if (!isRef(v)) return -1;
            const ck = `${v.ref}:${v.key}`;
            const known = stackIdOf.get(ck);
            if (known !== undefined) return known;
            const st = deref(v) as { frames?: Val[] } | undefined;
            let id = -1;
            if (st && Array.isArray(st.frames) && st.frames.length) {
                const names = st.frames.map(fr => frameName((fr as { method?: Val }).method)).reverse();
                const key = names.join('\n');
                let g = stackIds.get(key);
                if (g === undefined) { g = stackList.length; stackList.push(names); stackIds.set(key, g); }
                id = g;
            }
            stackIdOf.set(ck, id);
            return id;
        };

        // Pass 2: the events that have a stack trace.
        for (const ev of events) {
            const cls = classes.get(ev.type);
            if (!cls || cls.superType !== 'jdk.jfr.Event' || !cls.fields.some(f => f.name === 'stackTrace')) continue;
            if (stackEvents >= MAX_STACK_EVENTS) { out.cut = true; break; }
            cur.p = ev.at;
            try {
                cur.int(4); cur.int();
                const f = readFields(cls, 0) as { [k: string]: Val };
                const sid = resolveStack(f.stackTrace);
                if (sid < 0) continue;
                stackEvents++;
                let t = byType.get(cls.name);
                if (!t) { t = { n: 0, w: 0, d: 0, hasBytes: BYTES_FIELDS.some(n => cls.fields.some(x => x.name === n)), stacks: new Map() }; byType.set(cls.name, t); }
                const weight = Number(BYTES_FIELDS.map(n => f[n]).find(x => typeof x === 'number') ?? 0);
                const dur = typeof f.duration === 'number' ? (f.duration * 1e9) / ticksPerSecond : 0;
                let s = t.stacks.get(sid);
                if (!s) { s = { n: 0, w: 0, d: 0 }; t.stacks.set(sid, s); }
                s.n++; s.w += weight; s.d += dur;
                t.n++; t.w += weight; t.d += dur;
            } catch { /* one damaged event is skipped */ }
        }
        if (!size) break;
        base += size;
    }

    for (const [name, t] of byType) {
        const unit: JfrStacks['unit'] = t.hasBytes && t.w > 0 ? 'bytes' : t.d > 0 ? 'ns' : 'count';
        const pick = (s: { n: number; w: number; d: number }): number => (unit === 'bytes' ? s.w : unit === 'ns' ? s.d : s.n);
        out.profiles.push({
            name, unit, events: t.n,
            stacks: [...t.stacks].map(([sid, s]) => ({ frames: stackList[sid], value: pick(s) })).filter(s => s.value > 0),
        });
    }
    out.profiles.sort((a, c) => c.events - a.events);
    return out;
}
