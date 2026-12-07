/**
 * CRI Middleware audio: ADX and HCA (both decoded; a keyed HCA needs the key typed in), and the
 * containers AWB (`AFS2`) and ACB (`@UTF` table) that hold HCA / ADX waves.
 */

import { FormatError, Rd, ascii, startsWithTag, MAX_ITEMS } from './bytes';
import type { ContainerItem, DecodedAudio } from './decoded';
import { checkSize, type PcmClip } from './pcm';
import { awbSubKey, decodeHca } from './hca';

// ───────────────────────── ADX ─────────────────────────

interface AdxHeader { dataStart: number; encoding: number; blockSize: number; channels: number; rate: number; samples: number; cutoff: number; version: number; revision: number }

function readAdx(bytes: Uint8Array): AdxHeader {
    const rd = new Rd(bytes, false);
    if (rd.u16(0) !== 0x8000) throw new FormatError('not ADX');
    const copyright = rd.u16(2);
    if (copyright + 4 > bytes.length || ascii(bytes, copyright - 2, 6) !== '(c)CRI') throw new FormatError('no (c)CRI mark');
    const h: AdxHeader = {
        dataStart: copyright + 4, encoding: rd.u8(4), blockSize: rd.u8(5), channels: rd.u8(7), rate: rd.u32(8), samples: rd.u32(12), cutoff: rd.u16(16), version: rd.u8(18), revision: rd.u8(19),
    };
    if (h.channels < 1 || h.channels > 8 || h.rate < 1 || h.blockSize < 3) throw new FormatError('ADX header');
    return h;
}

/** ADX block: u16 scale then `blockSize - 2` bytes of 4-bit samples, a predictor from the high-pass cutoff. */
function decodeAdx(bytes: Uint8Array, h: AdxHeader): PcmClip {
    const rd = new Rd(bytes, false);
    const perBlock = (h.blockSize - 2) * 2;
    const frameBytes = h.blockSize * h.channels;
    const blocks = Math.min(Math.ceil(h.samples / perBlock), Math.floor((bytes.length - h.dataStart) / frameBytes));
    const total = Math.min(h.samples, blocks * perBlock);
    checkSize(total, h.channels);
    // Predictor coefficients (the standard ADX derivation, in 12-bit fixed point).
    const x = h.cutoff / h.rate;
    const a = Math.SQRT2 - Math.cos(2 * Math.PI * x);
    const b = Math.SQRT2 - 1;
    const c = (a - Math.sqrt((a + b) * (a - b))) / b;
    const c1 = Math.trunc(c * 8192), c2 = Math.trunc(c * c * -4096);
    // The version-3 library shifts each product; the version-4 one shifts their sum (vgmstream's adx_decoder.c).
    const v3 = h.version === 3;
    const out = Array.from({ length: h.channels }, () => new Float32Array(total));
    const h1 = new Int32Array(h.channels), h2 = new Int32Array(h.channels);
    for (let blk = 0; blk < blocks; blk++) {
        for (let ch = 0; ch < h.channels; ch++) {
            const at = h.dataStart + blk * frameBytes + ch * h.blockSize;
            const scale = rd.s16(at) + 1;
            for (let i = 0; i < perBlock; i++) {
                const idx = blk * perBlock + i;
                if (idx >= total) break;
                const byte = bytes[at + 2 + (i >> 1)];
                let nib = i & 1 ? byte & 15 : byte >> 4;
                if (nib >= 8) nib -= 16;
                let v = v3 ? nib * scale + ((c1 * h1[ch]) >> 12) + ((c2 * h2[ch]) >> 12) : nib * scale + ((c1 * h1[ch] + c2 * h2[ch]) >> 12);
                v = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
                h2[ch] = h1[ch]; h1[ch] = v;
                out[ch][idx] = v / 32768;
            }
        }
    }
    return { sampleRate: h.rate, channels: out };
}

export function decodeAdxFile(bytes: Uint8Array): DecodedAudio {
    const h = readAdx(bytes);
    const info: [string, string][] = [
        ['encoding', h.encoding === 3 ? 'ADX ADPCM' : h.encoding === 4 ? 'ADX exponential scale' : h.encoding === 2 ? 'ADX fixed coefficient' : h.encoding === 0x11 ? 'AHX (MPEG)' : String(h.encoding)],
        ['sampleRate', `${h.rate} Hz`], ['channels', String(h.channels)], ['frames', String(h.samples)], ['cutoff', `${h.cutoff} Hz`], ['version', `${h.version}.${h.revision}`],
    ];
    if (h.version === 4 && (h.revision === 8 || h.revision === 9)) return { format: 'CRI ADX', info, notes: ['adxEncrypted'] };
    if (h.encoding !== 3) return { format: 'CRI ADX', info, notes: ['codecUnsupported'] };
    return { format: 'CRI ADX', info, clip: decodeAdx(bytes, h), notes: [] };
}

// ───────────────────────── HCA ─────────────────────────

interface HcaHeader { version: string; channels: number; rate: number; blocks: number; mute: number; frameSize: number; cipher: number | null; loop: [number, number] | null; samples: number }

/** The header chunks; every tag byte may carry bit 7 when the header is masked. */
function readHca(bytes: Uint8Array): HcaHeader {
    if (bytes.length < 8 || (bytes[0] & 0x7f) !== 0x48 || (bytes[1] & 0x7f) !== 0x43 || (bytes[2] & 0x7f) !== 0x41 || (bytes[3] & 0x7f) !== 0) throw new FormatError('not HCA');
    const rd = new Rd(bytes, false);
    const tag = (at: number) => String.fromCharCode(...[0, 1, 2, 3].map(i => bytes[at + i] & 0x7f));
    const version = `${rd.u8(4)}.${rd.u8(5)}`;
    const dataOffset = rd.u16(6);
    let p = 8;
    const h: HcaHeader = { version, channels: 0, rate: 0, blocks: 0, mute: 0, frameSize: 0, cipher: null, loop: null, samples: 0 };
    while (p + 4 <= Math.min(dataOffset, bytes.length)) {
        const t = tag(p);
        if (t === 'fmt\0' || t === 'fmt ') {
            h.channels = rd.u8(p + 4);
            h.rate = (rd.u8(p + 5) << 16) | (rd.u8(p + 6) << 8) | rd.u8(p + 7);
            h.blocks = rd.u32(p + 8);
            h.mute = rd.u16(p + 12);
            p += 16;
        } else if (t === 'comp' || t === 'dec\0') { h.frameSize = rd.u16(p + 4); p += t === 'comp' ? 16 : 12; }
        else if (t === 'loop') { h.loop = [rd.u32(p + 4), rd.u32(p + 8)]; p += 16; }
        else if (t === 'ciph') { h.cipher = rd.u16(p + 4); p += 6; }
        else if (t === 'vbr\0') p += 8;
        else if (t === 'ath\0') p += 6;
        else if (t === 'rva\0') p += 8;
        else if (t === 'comm') p += 5 + rd.u8(p + 4);
        else if (t === 'pad\0') break;
        else break;
    }
    if (h.channels < 1 || h.rate < 1) throw new FormatError('HCA fmt chunk');
    h.samples = Math.max(0, h.blocks * 1024 - h.mute);
    return h;
}

function hcaInfo(h: HcaHeader): [string, string][] {
    const info: [string, string][] = [
        ['version', h.version], ['sampleRate', `${h.rate} Hz`], ['channels', String(h.channels)], ['blocks', String(h.blocks)],
        ['frames', String(h.samples)], ['frameSize', String(h.frameSize)],
        ['cipher', h.cipher === null || h.cipher === 0 ? 'none' : h.cipher === 1 ? 'keyless' : 'keyed'],
    ];
    if (h.loop) info.push(['loop', `blocks ${h.loop[0]}-${h.loop[1]}`]);
    return info;
}

/** A key typed as decimal or `0x` hex (the 64-bit form games publish); null when empty or not a number. */
export function parseHcaKey(text: string | undefined): bigint | null {
    const t = (text ?? '').trim();
    if (!t) return null;
    try {
        if (!/^(0x[0-9a-f]+|\d+)$/i.test(t)) return null;
        return BigInt.asUintN(64, BigInt(t));
    } catch { return null; }
}

export function describeHca(bytes: Uint8Array, key: bigint | null): DecodedAudio {
    const h = readHca(bytes);
    const info = hcaInfo(h);
    const format = 'CRI HCA';
    if (h.cipher === 56) {
        if (key === null) return { format, info, notes: ['hcaNeedsKey'] };
        try { return { format, info, clip: decodeHca(bytes, key), notes: ['hcaKeyUsed'] }; } catch { return { format, info, notes: ['hcaWrongKey'] }; }
    }
    return { format, info, clip: decodeHca(bytes, 0n), notes: [] };
}

// ───────────────────────── AFS2 (.awb) ─────────────────────────

function itemOf(bytes: Uint8Array, id: string, from: number, to: number, key: bigint | null, subKey: number): ContainerItem {
    const part = bytes.subarray(from, to);
    const base = { id, name: id, size: to - from } as const;
    try {
        if (part.length >= 4 && (part[0] & 0x7f) === 0x48 && (part[1] & 0x7f) === 0x43 && (part[2] & 0x7f) === 0x41) {
            const h = readHca(part);
            const usable = h.cipher !== 56 || key !== null;
            return {
                ...base, codec: `HCA${h.cipher === 56 ? ' (keyed)' : h.cipher === 1 ? ' (keyless)' : ''}`, sampleRate: h.rate, channels: h.channels, seconds: h.samples / h.rate,
                decode: usable ? () => decodeHca(part, h.cipher === 56 && key !== null ? awbSubKey(key, subKey) : 0n) : undefined,
            };
        }
        if (part.length >= 20 && part[0] === 0x80 && part[1] === 0x00) {
            const h = readAdx(part);
            return { ...base, codec: 'ADX', sampleRate: h.rate, channels: h.channels, seconds: h.samples / h.rate, decode: h.encoding === 3 ? () => decodeAdx(part, h) : undefined };
        }
    } catch { /* fall through to the unknown entry */ }
    const magic = ascii(part, 0, 4).replace(/[^\x20-\x7e]/g, '.');
    return { ...base, codec: magic || '?', sampleRate: 0, channels: 0, seconds: null };
}

function listAfs2(bytes: Uint8Array, key: bigint | null, names?: Map<number, string>): ContainerItem[] {
    if (!startsWithTag(bytes, 'AFS2')) throw new FormatError('not AFS2');
    const rd = new Rd(bytes, true);
    const offSize = rd.u8(5);
    const count = rd.u32(8);
    const align = rd.u16(12) || 32;
    const subKey = rd.u16(14);
    if (offSize !== 2 && offSize !== 4) throw new FormatError('AFS2 offset size');
    const n = Math.min(count, MAX_ITEMS * 4);
    const ids: number[] = [];
    for (let i = 0; i < n; i++) ids.push(rd.u16(16 + i * 2));
    const offAt = 16 + count * 2;
    const offset = (i: number) => (offSize === 2 ? rd.u16(offAt + i * 2) : rd.u32(offAt + i * 4));
    const items: ContainerItem[] = [];
    for (let i = 0; i < n; i++) {
        const from = Math.ceil(offset(i) / align) * align;
        const to = Math.min(bytes.length, offset(i + 1));
        if (from >= to || from >= bytes.length) continue;
        const it = itemOf(bytes, String(ids[i]), from, to, key, subKey);
        const nm = names?.get(ids[i]);
        if (nm) it.name = `${nm} (${ids[i]})`;
        items.push(it);
    }
    return items;
}

export function describeAwb(bytes: Uint8Array, key: bigint | null): DecodedAudio {
    const items = listAfs2(bytes, key);
    return { format: 'CRI AWB (AFS2)', info: [['entries', String(items.length)]], items, notes: [] };
}

// ───────────────────────── ACB (@UTF table) ─────────────────────────

type UtfValue = number | bigint | string | Uint8Array | null;
interface UtfTable { name: string; rows: Record<string, UtfValue>[] }

function readUtf(bytes: Uint8Array, at: number, depth = 0): UtfTable {
    if (!startsWithTag(bytes, '@UTF', at) || depth > 4) throw new FormatError('not @UTF');
    const rd = new Rd(bytes, false);
    const base = at + 8;
    const rowsOffset = base + rd.u16(at + 10), strings = base + rd.u32(at + 12), data = base + rd.u32(at + 16);
    const nameOff = rd.u32(at + 20), nCols = rd.u16(at + 24), rowSize = rd.u16(at + 26), nRows = rd.u32(at + 28);
    const str = (off: number) => {
        let e = strings + off;
        while (e < bytes.length && bytes[e] !== 0) e++;
        return ascii(bytes, strings + off, e - strings - off);
    };
    const cols: { flag: number; name: string; constAt: number }[] = [];
    let p = at + 32;
    for (let i = 0; i < Math.min(nCols, 512); i++) {
        const flag = rd.u8(p);
        const name = str(rd.u32(p + 1));
        p += 5;
        const constAt = p;
        if ((flag & 0xf0) === 0x30) p += typeSize(flag & 0x0f);
        cols.push({ flag, name, constAt });
    }
    const readValue = (type: number, q: number): UtfValue => {
        switch (type) {
            case 0: return rd.u8(q);
            case 1: return (rd.u8(q) << 24) >> 24;
            case 2: return rd.u16(q);
            case 3: return rd.s16(q);
            case 4: return rd.u32(q);
            case 5: return rd.s32(q);
            case 6: return rd.dv.getBigUint64(q, false);
            case 7: return rd.dv.getBigInt64(q, false);
            case 8: return rd.f32(q);
            case 9: return rd.dv.getFloat64(q, false);
            case 10: return str(rd.u32(q));
            case 11: { const off = rd.u32(q), size = rd.u32(q + 4); return bytes.subarray(data + off, Math.min(bytes.length, data + off + size)); }
            default: return null;
        }
    };
    const rows: Record<string, UtfValue>[] = [];
    for (let r = 0; r < Math.min(nRows, MAX_ITEMS * 4); r++) {
        const row: Record<string, UtfValue> = {};
        let q = rowsOffset + r * rowSize;
        for (const c of cols) {
            const kind = c.flag & 0xf0, type = c.flag & 0x0f;
            if (kind === 0x50) { row[c.name] = readValue(type, q); q += typeSize(type); }
            else if (kind === 0x30) row[c.name] = readValue(type, c.constAt);
            else row[c.name] = null;
        }
        rows.push(row);
    }
    return { name: str(nameOff), rows };
}

function typeSize(type: number): number {
    return type === 0 || type === 1 ? 1 : type === 2 || type === 3 ? 2 : type === 6 || type === 7 || type === 9 || type === 11 ? 8 : 4;
}

const asNum = (v: UtfValue | undefined): number => (typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : 0);
const asBytes = (v: UtfValue | undefined): Uint8Array | null => (v instanceof Uint8Array && v.length > 0 ? v : null);

const ENCODE_TYPES: Record<number, string> = { 0: 'ADX', 1: 'ADX', 2: 'HCA', 3: 'HCA', 4: 'ADX', 5: 'HCA', 6: 'HCA', 7: 'VAG', 8: 'ATRAC3', 9: 'BCWAV', 10: 'NintendoDSP' };

export function describeAcb(bytes: Uint8Array, key: bigint | null): DecodedAudio {
    const root = readUtf(bytes, 0).rows[0];
    if (!root) throw new FormatError('empty ACB');
    const info: [string, string][] = [['name', String(root.Name ?? '')], ['version', `0x${asNum(root.Version).toString(16)}`]];
    const names = new Map<number, string>();
    const cueNames = asBytes(root.CueNameTable) ? readUtf(asBytes(root.CueNameTable)!, 0).rows : [];
    const cues = asBytes(root.CueTable) ? readUtf(asBytes(root.CueTable)!, 0).rows : [];
    const waveTable = asBytes(root.WaveformTable) ? readUtf(asBytes(root.WaveformTable)!, 0).rows : [];
    // A cue's name goes to the wave its sequence points at; without walking sequences, name by cue order.
    cueNames.forEach(r => { const idx = asNum(r.CueIndex); const cue = cues[idx]; if (cue && waveTable.length) names.set(asNum(cue.ReferenceIndex), String(r.CueName ?? '')); });
    info.push(['cues', String(cueNames.length)], ['waveforms', String(waveTable.length)]);
    let items: ContainerItem[] = [];
    const awb = asBytes(root.AwbFile);
    if (awb && startsWithTag(awb, 'AFS2')) items = listAfs2(awb, key);
    else {
        // Streamed: only the table's own description of each wave is here.
        items = waveTable.slice(0, MAX_ITEMS).map((r, i) => ({
            id: String(asNum(r.Id ?? r.MemoryAwbId ?? r.StreamAwbId ?? i)), name: `#${i}`, codec: `${ENCODE_TYPES[asNum(r.EncodeType)] ?? asNum(r.EncodeType)}${asNum(r.Streaming) ? ' (streamed)' : ''}`,
            sampleRate: asNum(r.SamplingRate), channels: asNum(r.NumChannels), seconds: asNum(r.SamplingRate) > 0 ? asNum(r.NumSamples) / asNum(r.SamplingRate) : null, size: 0,
        }));
        info.push(['awb', 'external']);
    }
    for (const [i, nm] of names) { const it = items[i]; if (it && nm && !it.name.includes(nm)) it.name = `${nm} (${it.id})`; }
    return { format: 'CRI ACB', info, items, notes: awb ? [] : ['acbExternalAwb'] };
}
