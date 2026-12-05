// Flow Cytometry Standard 2.0 / 3.0 / 3.1 (.fcs .lmd): HEADER, TEXT keywords,
// list-mode DATA (integer, float, double). Events are decoded to Float32 per
// parameter; channels with a log amplifier ($PnE) become linear values so a
// log axis works on every parameter.

import { boundedCount } from '../../Common/parseLimits';
import { SignalError, fmt, latin1, type FcsDoc, type FcsParam, type InfoRow } from './types';

/** Events x parameters decoded at most (a float each). */
const MAX_VALUES = 24_000_000;

function looksLikeFcs(head: Uint8Array): boolean {
    return head.length >= 58 && head[0] === 0x46 && head[1] === 0x43 && head[2] === 0x53;
}

function parseText(text: string): Map<string, string> {
    const kv = new Map<string, string>();
    if (text.length < 2) return kv;
    const d = text[0];
    // Pairs split on the delimiter; a doubled delimiter is a literal one.
    const parts: string[] = [];
    let cur = '';
    for (let i = 1; i < text.length; i++) {
        const ch = text[i];
        if (ch === d) {
            if (text[i + 1] === d) { cur += d; i++; } else { parts.push(cur); cur = ''; }
        } else cur += ch;
    }
    if (cur) parts.push(cur);
    for (let i = 0; i + 1 < parts.length; i += 2) kv.set(parts[i].trim().toUpperCase(), parts[i + 1].trim());
    return kv;
}

const num = (s: string | undefined, def = 0) => {
    const v = s === undefined ? NaN : parseFloat(s);
    return Number.isFinite(v) ? v : def;
};

export function parseFcs(b: Uint8Array, filename: string): FcsDoc {
    if (!looksLikeFcs(b)) throw new SignalError('FORMAT', 'not FCS');
    const version = latin1(b, 0, 6);
    const field = (i: number) => {
        const s = latin1(b, 10 + i * 8, 18 + i * 8).trim();
        return s === '' ? 0 : parseInt(s, 10) || 0;
    };
    const textStart = field(0), textEnd = field(1);
    if (!(textStart >= 0) || textEnd < textStart || textEnd >= b.length + 1) throw new SignalError('TRUNCATED', 'TEXT segment');
    const kv = parseText(latin1(b, textStart, Math.min(textEnd + 1, b.length)));
    let dataStart = field(2), dataEnd = field(3);
    if (dataStart === 0 && dataEnd === 0) {
        dataStart = num(kv.get('$BEGINDATA'));
        dataEnd = num(kv.get('$ENDDATA'));
    }
    const par = Math.floor(num(kv.get('$PAR')));
    const total = Math.floor(num(kv.get('$TOT')));
    if (par < 1 || par > 512) throw new SignalError('FORMAT', '$PAR');
    const dtype = (kv.get('$DATATYPE') ?? 'I').toUpperCase();
    const mode = (kv.get('$MODE') ?? 'L').toUpperCase();
    if (mode !== 'L') throw new SignalError('UNSUPPORTED', `$MODE ${mode}`);
    if (dtype === 'A') throw new SignalError('UNSUPPORTED', 'ASCII data');

    const bits: number[] = [];
    const ranges: number[] = [];
    const decades: number[] = [];
    const offsets: number[] = [];
    for (let p = 1; p <= par; p++) {
        bits.push(Math.floor(num(kv.get(`$P${p}B`), dtype === 'D' ? 64 : dtype === 'F' ? 32 : 16)));
        ranges.push(num(kv.get(`$P${p}R`), 262144));
        const e = (kv.get(`$P${p}E`) ?? '0,0').split(',');
        decades.push(num(e[0]));
        offsets.push(num(e[1]));
    }
    const rowBytes = bits.reduce((a, c) => a + c / 8, 0);
    if (!(rowBytes > 0) || bits.some(x => x % 8 !== 0 || x > 64 || x < 8)) throw new SignalError('UNSUPPORTED', 'bit widths');
    if (dataEnd <= 0 || dataEnd < dataStart) dataEnd = b.length - 1;
    const avail = Math.floor((Math.min(dataEnd + 1, b.length) - dataStart) / rowBytes);
    const events = boundedCount(total > 0 ? total : avail, avail, Math.floor(MAX_VALUES / par));
    if (events === 0) throw new SignalError('EMPTY', 'no events');

    const bo = (kv.get('$BYTEORD') ?? '1,2,3,4').replace(/\s/g, '');
    // 1,2,3,4 is little endian; 4,3,2,1 big endian; anything else is a word-swapped order.
    const little = bo.startsWith('1');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const data = Array.from({ length: par }, () => new Float32Array(events));
    let pos = dataStart;
    for (let e = 0; e < events; e++) {
        for (let p = 0; p < par; p++) {
            const w = bits[p] / 8;
            let v: number;
            if (dtype === 'F') v = dv.getFloat32(pos, little);
            else if (dtype === 'D') v = dv.getFloat64(pos, little);
            else if (w === 1) v = dv.getUint8(pos);
            else if (w === 2) v = dv.getUint16(pos, little);
            else if (w === 4) v = dv.getUint32(pos, little);
            else if (w === 8) v = Number(dv.getBigUint64(pos, little));
            else v = dv.getUint8(pos);
            pos += w;
            if (dtype === 'I') {
                // The range is the bit mask for power-of-two channels.
                const r = ranges[p];
                if (r > 1 && (r & (r - 1)) === 0 && r <= 2 ** 32 && bits[p] <= 32) v = v % r;
            }
            const dec = decades[p];
            if (dec > 0 && ranges[p] > 0) v = (offsets[p] || 1) * 10 ** ((dec * v) / ranges[p]);
            data[p][e] = v;
        }
    }

    const params: FcsParam[] = [];
    for (let p = 0; p < par; p++) {
        let min = Infinity, max = -Infinity, minPos = Infinity;
        const col = data[p];
        for (let e = 0; e < events; e++) {
            const v = col[e];
            if (!Number.isFinite(v)) continue;
            if (v < min) min = v;
            if (v > max) max = v;
            if (v > 0 && v < minPos) minPos = v;
        }
        if (!Number.isFinite(min)) { min = 0; max = 1; }
        params.push({
            index: p,
            name: kv.get(`$P${p + 1}N`) ?? `P${p + 1}`,
            stain: kv.get(`$P${p + 1}S`) ?? '',
            range: ranges[p],
            decades: decades[p],
            min, max,
            minPositive: Number.isFinite(minPos) ? minPos : 1,
        });
    }

    const notes: string[] = [];
    if (events < total) notes.push(`events ${events} / ${total}`);
    const info: InfoRow[] = [['Format', version], ['Events', String(total || events)], ['Parameters', String(par)]];
    for (const [label, key] of [['Cytometer', '$CYT'], ['Specimen', '$SMNO'], ['Sample ID', '$SRC'], ['Date', '$DATE'], ['Begin', '$BTIM'], ['End', '$ETIM'], ['Operator', '$OP'], ['Institution', '$INST'], ['Volume (µL)', '$VOL']] as const) {
        const v = kv.get(key);
        if (v) info.push([label, v]);
    }
    info.push(['Data type', `${dtype}${dtype === 'I' ? ` (${[...new Set(bits)].join('/')} bit)` : ''}`]);
    if (decades.some(d => d > 0)) info.push(['Log channels', params.filter(p => p.decades > 0).length + ' ($PnE)']);
    const keywords: InfoRow[] = [...kv.entries()].filter(([k]) => !/^\$P\d+[A-Z]$/.test(k)).slice(0, 400);
    void fmt;
    return { kind: 'fcs', format: version, title: filename, params, data, events, total: total || events, info, keywords, notes };
}
