/** Builds small, format-correct EDF / EDF+ / BDF files in memory for the tests. */

export interface SigSpec {
    label: string;
    transducer?: string;
    dim?: string;
    physMin?: number;
    physMax?: number;
    digMin?: number;
    digMax?: number;
    prefilter?: string;
    spr: number;
    /** Digital value of sample k in record r. */
    sample?: (r: number, k: number) => number;
    /** TAL text (with 0x14 / 0x15 / 0x00 as \x14 / \x15 / \x00) for record r. */
    tal?: (r: number) => string;
}

export interface EdfSpec {
    flavor?: 'edf' | 'bdf';
    patient?: string;
    recording?: string;
    startDate?: string;
    startTime?: string;
    reserved?: string;
    records: number;
    /** Written into the header instead of `records` (e.g. -1). */
    declaredRecords?: number;
    duration: number;
    signals: SigSpec[];
    /** Bytes chopped off the end of the file. */
    chop?: number;
}

const pad = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s + ' '.repeat(n - s.length));

export function buildEdf(spec: EdfSpec): Uint8Array {
    const flavor = spec.flavor ?? 'edf';
    const bps = flavor === 'bdf' ? 3 : 2;
    const ns = spec.signals.length;
    let h = '';
    h += flavor === 'bdf' ? 'ÿBIOSEMI' : pad('0', 8);
    h += pad(spec.patient ?? 'X X X X', 80);
    h += pad(spec.recording ?? 'Startdate X X X X', 80);
    h += pad(spec.startDate ?? '01.02.03', 8);
    h += pad(spec.startTime ?? '10.20.30', 8);
    h += pad(String(256 * (ns + 1)), 8);
    h += pad(spec.reserved ?? (flavor === 'bdf' ? '24BIT' : ''), 44);
    h += pad(String(spec.declaredRecords ?? spec.records), 8);
    h += pad(String(spec.duration), 8);
    h += pad(String(ns), 4);
    const S = spec.signals;
    const isAnn = (s: SigSpec) => !!s.tal;
    for (const s of S) h += pad(s.label, 16);
    for (const s of S) h += pad(s.transducer ?? '', 80);
    for (const s of S) h += pad(s.dim ?? (isAnn(s) ? '' : 'uV'), 8);
    for (const s of S) h += pad(String(s.physMin ?? (isAnn(s) ? -1 : -3276.8)), 8);
    for (const s of S) h += pad(String(s.physMax ?? (isAnn(s) ? 1 : 3276.7)), 8);
    for (const s of S) h += pad(String(s.digMin ?? (bps === 3 ? -8388608 : -32768)), 8);
    for (const s of S) h += pad(String(s.digMax ?? (bps === 3 ? 8388607 : 32767)), 8);
    for (const s of S) h += pad(s.prefilter ?? '', 80);
    for (const s of S) h += pad(String(s.spr), 8);
    for (let i = 0; i < ns; i++) h += pad('', 32);

    const recordBytes = S.reduce((a, s) => a + s.spr * bps, 0);
    const out = new Uint8Array(h.length + recordBytes * spec.records);
    for (let i = 0; i < h.length; i++) out[i] = h.charCodeAt(i) & 0xff;
    let p = h.length;
    const enc = new TextEncoder();
    for (let r = 0; r < spec.records; r++) {
        for (const s of S) {
            const n = s.spr * bps;
            if (s.tal) {
                const b = enc.encode(s.tal(r));
                if (b.length > n) throw new Error('TAL does not fit');
                out.set(b, p);
            } else {
                for (let k = 0; k < s.spr; k++) {
                    const v = s.sample ? s.sample(r, k) : 0;
                    out[p + k * bps] = v & 0xff;
                    out[p + k * bps + 1] = (v >> 8) & 0xff;
                    if (bps === 3) out[p + k * bps + 2] = (v >> 16) & 0xff;
                }
            }
            p += n;
        }
    }
    return spec.chop ? out.subarray(0, out.length - spec.chop) : out;
}
