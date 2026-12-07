import { Bin, fileSize, unixMs } from './bin';
import { ForensicError, col, section, type Doc, type Row } from './model';

// A Java Flight Recorder file (`.jfr`): the chunk header (version, start, length),
// the event types the recording defines and how many events of each it holds. The
// events' fields (stack traces, values) are not decoded.

export const isJfr = (b: Uint8Array): boolean => b.length >= 68 && b[0] === 0x46 && b[1] === 0x4c && b[2] === 0x52 && b[3] === 0;

/** A JFR variable-length integer: 7 bits per byte, little-endian, at most 9 bytes (the ninth holds a full 8). */
function leb(b: Uint8Array, p: number): [number, number] {
    let r = 0;
    for (let i = 0; i < 9 && p < b.length; i++) {
        const c = b[p++];
        if (i === 8) { r += c * 2 ** 56; break; }
        r += (c & 0x7f) * 2 ** (7 * i);
        if (!(c & 0x80)) break;
    }
    return [r, p];
}

interface MetaClass { id: number; name: string; superType: string }

/** The classes of a metadata event, and the event ids among them. */
function readMetadata(b: Uint8Array, at: number): MetaClass[] {
    let p = at;
    let v: number;
    [, p] = leb(b, p); // size
    [, p] = leb(b, p); // type 0
    [, p] = leb(b, p); // start
    [, p] = leb(b, p); // duration
    [, p] = leb(b, p); // metadata id
    [v, p] = leb(b, p);
    const count = Math.min(v, 100000);
    const strings: string[] = [];
    for (let i = 0; i < count && p < b.length; i++) {
        const enc = b[p++];
        if (enc === 3 || enc === 5) {
            [v, p] = leb(b, p);
            strings.push(new TextDecoder().decode(b.subarray(p, p + v)));
            p += v;
        } else if (enc === 4) {
            [v, p] = leb(b, p);
            let s = '';
            for (let k = 0; k < v && p < b.length; k++) { let c: number; [c, p] = leb(b, p); s += String.fromCharCode(c); }
            strings.push(s);
        } else strings.push('');
    }
    const classes: MetaClass[] = [];
    let budget = 400_000;
    const element = (depth: number): void => {
        if (depth > 12 || budget-- <= 0 || p >= b.length) throw new Error('metadata');
        let nameIdx: number;
        [nameIdx, p] = leb(b, p);
        const name = strings[nameIdx] ?? '';
        let na: number;
        [na, p] = leb(b, p);
        const attrs = new Map<string, string>();
        for (let i = 0; i < na; i++) {
            let k: number;
            let val: number;
            [k, p] = leb(b, p);
            [val, p] = leb(b, p);
            attrs.set(strings[k] ?? '', strings[val] ?? '');
        }
        if (name === 'class') classes.push({ id: Number(attrs.get('id')), name: attrs.get('name') ?? '', superType: attrs.get('superType') ?? '' });
        let nc: number;
        [nc, p] = leb(b, p);
        for (let i = 0; i < nc; i++) element(depth + 1);
    };
    element(0);
    return classes;
}

export function parseJfr(bytes: Uint8Array, truncated: boolean): Doc {
    if (!isJfr(bytes)) throw new ForensicError('notJfr');
    const d = new Bin(bytes, false);
    const summary: Array<[string, string]> = [
        ['version', `${d.u16(4)}.${d.u16(6)}`],
        ['start', unixMs(d.u64(32) / 1e6)],
        ['duration', `${(d.u64(40) / 1e9).toFixed(2)} s`],
    ];
    const names = new Map<number, string>();
    const counts = new Map<number, number>();
    let chunks = 0;
    let events = 0;
    let base = 0;
    while (base + 68 <= bytes.length && d.latin1(base, 3) === 'FLR' && chunks < 1000) {
        chunks++;
        const size = d.u64(base + 8);
        const metaOff = d.u64(base + 24);
        if (metaOff > 0 && base + metaOff < bytes.length) {
            try { for (const c of readMetadata(bytes, base + metaOff)) names.set(c.id, c.superType === 'jdk.jfr.Event' ? c.name : names.get(c.id) ?? ''); } catch { /* the events are counted without names */ }
        }
        const end = Math.min(bytes.length, base + (size || bytes.length));
        let p = base + 68;
        while (p < end) {
            const [len, q] = leb(bytes, p);
            if (len <= 0) break;
            const [type] = leb(bytes, q);
            counts.set(type, (counts.get(type) ?? 0) + 1);
            events++;
            p += len;
        }
        if (!size) break;
        base += size;
    }
    const rows: Row[] = [...counts.entries()]
        .filter(([id]) => id > 1)
        .map(([id, n]) => ({ cells: [names.get(id) || `#${id}`, n] as Row['cells'] }))
        .sort((x, y) => Number(y.cells[1]) - Number(x.cells[1]));
    summary.push(['chunks', String(chunks)], ['events', String(events)], ['size', fileSize(bytes.length)]);
    return {
        format: 'jfr',
        summary,
        sections: [section('eventTypes', [col('name', { mono: true }), col('count', { num: true })], rows)],
        notes: ['jfrNoFields', ...(truncated ? ['headOnly'] : [])],
    };
}
