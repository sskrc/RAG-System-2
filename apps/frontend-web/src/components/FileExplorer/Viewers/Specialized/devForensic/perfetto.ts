import { gunzipSync } from 'fflate';
import { ForensicError } from './model';
import { pbFields } from './proto';

// A Perfetto trace (`.pftrace`, `.perfetto-trace`): the protobuf `Trace` of
// TracePackets. The track events (slices, instants, counters) are put on their
// tracks with the nesting the begin/end pairs give; what other packets hold (ftrace,
// process stats, system info) is only counted.

export interface PfSlice { ts: number; dur: number; name: string; cat: string; depth: number }

export interface PfTrack {
    uuid: number;
    parent: number;
    name: string;
    kind: 'process' | 'thread' | 'counter' | 'track';
    pid: number;
    tid: number;
    slices: PfSlice[];
    maxDepth: number;
    counter: Array<[number, number]>;
}

export interface PerfettoTrace {
    /** Tracks that have slices or counter values, in the order they were declared. */
    tracks: PfTrack[];
    start: number;
    end: number;
    packets: number;
    events: number;
    /** Packet kinds and how many of each. */
    kinds: Array<[string, number]>;
    cut: boolean;
}

const MAX_SLICES = 600_000;
const MAX_PACKETS = 4_000_000;
const PACKET_KINDS: Record<number, string> = { 1: 'ftrace_events', 2: 'process_tree', 3: 'process_stats', 4: 'inode_file_map', 5: 'chrome_events', 6: 'clock_snapshot', 7: 'sys_stats', 11: 'track_event', 12: 'interned_data', 33: 'trace_config', 34: 'trace_stats', 60: 'track_descriptor' };

/** Whether `b` starts like a Trace: a TracePacket (field 1, length-delimited), whose first field is a known one. */
function isPerfettoTrace(b: Uint8Array): boolean {
    if (b.length < 8 || b[0] !== 0x0a) return false;
    // The packet's length is a varint; its content then starts with a field key.
    let p = 1;
    while (p < 6 && b[p] & 0x80) p++;
    p++;
    const key = b[p];
    return key !== undefined && (key & 7) <= 5 && key >> 3 > 0 && key >> 3 < 200;
}

interface Seq { names: Map<number, string>; cats: Map<number, string>; lastTs: number }

export function parsePerfetto(input: Uint8Array): PerfettoTrace {
    let b = input;
    if (b.length > 2 && b[0] === 0x1f && b[1] === 0x8b) {
        try { b = gunzipSync(b); } catch { throw new ForensicError('gzip'); }
    }
    if (!isPerfettoTrace(b)) throw new ForensicError('notPerfetto');
    const dec = new TextDecoder();
    const text = (s: number, e: number) => dec.decode(b.subarray(s, e));
    const tracks = new Map<number, PfTrack>();
    const stacks = new Map<number, PfSlice[]>();
    const seqs = new Map<number, Seq>();
    const kinds = new Map<number, number>();
    let packets = 0;
    let events = 0;
    let slices = 0;
    let start = Infinity;
    let end = 0;
    let cut = false;
    const track = (uuid: number): PfTrack => {
        let t = tracks.get(uuid);
        if (!t) {
            t = { uuid, parent: 0, name: '', kind: 'track', pid: 0, tid: 0, slices: [], maxDepth: 0, counter: [] };
            tracks.set(uuid, t);
        }
        return t;
    };
    const interned = (seq: Seq, s: number, e: number) => {
        pbFields(b, s, e, (f, w, _v, ps, pe) => {
            if (w !== 2 || (f !== 1 && f !== 2)) return;
            let iid = 0;
            let name = '';
            pbFields(b, ps, pe, (nf, nw, nv, ns, ne) => {
                if (nf === 1 && nw === 0) iid = nv;
                else if (nf === 2 && nw === 2) name = text(ns, ne);
            });
            (f === 1 ? seq.cats : seq.names).set(iid, name);
        });
    };
    const descriptor = (s: number, e: number) => {
        let uuid = 0;
        let parent = 0;
        let name = '';
        let kind: PfTrack['kind'] = 'track';
        let pid = 0;
        let tid = 0;
        pbFields(b, s, e, (f, w, v, ps, pe) => {
            if (f === 1 && w === 0) uuid = v;
            else if (f === 5 && w === 0) parent = v;
            else if ((f === 2 || f === 10) && w === 2 && !name) name = text(ps, pe);
            else if (f === 8 && w === 2) kind = 'counter';
            else if (f === 3 && w === 2) {
                kind = 'process';
                pbFields(b, ps, pe, (pf, pw, pv, ss, se) => {
                    if (pf === 1 && pw === 0) pid = pv;
                    else if (pf === 6 && pw === 2) name = name || text(ss, se);
                });
            } else if (f === 4 && w === 2) {
                kind = 'thread';
                pbFields(b, ps, pe, (tf, tw, tv, ss, se) => {
                    if (tf === 1 && tw === 0) pid = tv;
                    else if (tf === 2 && tw === 0) tid = tv;
                    else if (tf === 5 && tw === 2) name = name || text(ss, se);
                });
            }
        });
        const t = track(uuid);
        Object.assign(t, { parent, kind: t.kind === 'counter' ? 'counter' : kind, pid: pid || t.pid, tid: tid || t.tid });
        if (name) t.name = name;
    };

    pbFields(b, 0, b.length, (field, wire, _v, ps, pe) => {
        if (field !== 1 || wire !== 2) return;
        if (packets >= MAX_PACKETS) { cut = true; return; }
        packets++;
        let ts = 0;
        let seqId = 0;
        let clock = 0;
        let flags = 0;
        const found: { ev: [number, number] | null } = { ev: null };
        const descs: Array<[number, number]> = [];
        const inter: Array<[number, number]> = [];
        pbFields(b, ps, pe, (f, w, v, s, e) => {
            if (w === 0) {
                if (f === 8) ts = v;
                else if (f === 10) seqId = v;
                else if (f === 58) clock = v;
                else if (f === 13) flags = v;
            }
            if (w === 2) {
                kinds.set(f, (kinds.get(f) ?? 0) + 1);
                if (f === 11) found.ev = [s, e];
                else if (f === 60) descs.push([s, e]);
                else if (f === 12) inter.push([s, e]);
            }
        });
        let seq = seqs.get(seqId);
        if (!seq) { seq = { names: new Map(), cats: new Map(), lastTs: 0 }; seqs.set(seqId, seq); }
        if (flags & 1) { seq.names.clear(); seq.cats.clear(); seq.lastTs = 0; }
        // Clock 64 is the incremental one: the packet's timestamp is the step from the one before.
        if (clock === 64) { ts += seq.lastTs; seq.lastTs = ts; }
        for (const [s, e] of inter) interned(seq, s, e);
        for (const [s, e] of descs) descriptor(s, e);
        const ev = found.ev;
        if (!ev) return;
        events++;
        let type = 0;
        let uuid = 0;
        let name = '';
        let nameIid = 0;
        const catIids: number[] = [];
        const cats: string[] = [];
        let counter: number | null = null;
        const [es, ee] = ev;
        pbFields(b, es, ee, (f, w, v, s, e) => {
            if (f === 9 && w === 0) type = v;
            else if (f === 11 && w === 0) uuid = v;
            else if (f === 23 && w === 2) name = text(s, e);
            else if (f === 10 && w === 0) nameIid = v;
            else if (f === 22 && w === 2) cats.push(text(s, e));
            else if (f === 3 && w === 0) catIids.push(v);
            else if (f === 3 && w === 2) {
                // Packed: a run of varints.
                let r = 0;
                let shift = 0;
                for (let i = s; i < e; i++) {
                    r += (b[i] & 0x7f) * 2 ** shift;
                    if (b[i] & 0x80) shift += 7; else { catIids.push(r); r = 0; shift = 0; }
                }
            }
            else if (f === 30 && w === 0) counter = v >= 2 ** 63 ? v - 2 ** 64 : v;
            else if (f === 44 && w === 1) counter = new DataView(b.buffer, b.byteOffset + s, 8).getFloat64(0, true);
        });
        if (!name && nameIid) name = seq.names.get(nameIid) ?? '';
        const cat = cats.length ? cats.join(',') : catIids.map(i => seq.cats.get(i) ?? '').filter(Boolean).join(',');
        const key = uuid || -seqId - 1;
        const t = track(key);
        if (!uuid && !t.name) t.name = `sequence ${seqId}`;
        if (ts < start) start = ts;
        if (ts > end) end = ts;
        if (type === 4) {
            if (counter !== null && t.counter.length < 200_000) t.counter.push([ts, counter]);
            return;
        }
        if (slices >= MAX_SLICES) { cut = true; return; }
        let stack = stacks.get(key);
        if (!stack) { stack = []; stacks.set(key, stack); }
        if (type === 1) {
            const s: PfSlice = { ts, dur: -1, name, cat, depth: stack.length };
            stack.push(s);
            t.slices.push(s);
            slices++;
            if (s.depth > t.maxDepth) t.maxDepth = s.depth;
        } else if (type === 2) {
            const s = stack.pop();
            if (s) s.dur = Math.max(0, ts - s.ts);
        } else if (type === 3) {
            t.slices.push({ ts, dur: 0, name, cat, depth: stack.length });
            slices++;
            if (stack.length > t.maxDepth) t.maxDepth = stack.length;
        }
    });
    if (packets === 0) throw new ForensicError('notPerfetto');
    if (!Number.isFinite(start)) start = 0;
    // Slices still open when the trace ends run to its end.
    for (const t of tracks.values()) for (const s of t.slices) if (s.dur < 0) s.dur = Math.max(0, end - s.ts);
    const named = [...tracks.values()].filter(t => t.slices.length > 0 || t.counter.length > 0);
    const proc = new Map<number, PfTrack>();
    for (const t of tracks.values()) if (t.kind === 'process') proc.set(t.uuid, t);
    for (const t of named) {
        const parent = proc.get(t.parent);
        const label = t.kind === 'thread' ? `${t.name || 'thread'} (${t.tid})` : t.kind === 'process' ? `${t.name || 'process'} (${t.pid})` : t.name || `track ${t.uuid}`;
        t.name = parent && t.kind !== 'process' ? `${parent.name || 'process'} / ${label}` : label;
    }
    let last = end;
    for (const t of named) for (const s of t.slices) if (s.ts + s.dur > last) last = s.ts + s.dur;
    return {
        tracks: named,
        start,
        end: last,
        packets,
        events,
        kinds: [...kinds.entries()].sort((x, y) => y[1] - x[1]).map(([f, n]) => [PACKET_KINDS[f] ?? `#${f}`, n]),
        cut,
    };
}
