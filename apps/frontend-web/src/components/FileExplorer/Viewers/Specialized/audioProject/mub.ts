// MUCOM88 compiled song (.mub): "MUC8" (MUCOM88's own), "MUB8" (its extended
// form) or "muPb" (mucomDotNET's). What is read is the fixed header and the
// song's information (the `#title`, `#composer`, `#comment` lines, Shift_JIS)
// that the compiler stores in it. No engine here plays a compiled song (the
// FM music viewer compiles MML text), so this is the information only. The
// layout is mucomDotNET's MUBHeader.cs and ExtendFormat.txt.

import { decodeText, fileSizeLabel, hex, ProjectFormatError, type AudioProjectInfo, type Section } from './model';

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const tag = (b: Uint8Array, o: number, n = 4) => String.fromCharCode(...b.subarray(o, o + n));

/** The mark of one of the three forms. */
export function looksLikeMub(head: Uint8Array): boolean {
    if (head.length < 32) return false;
    const m = tag(head, 0);
    return m === 'MUC8' || m === 'MUB8' || m === 'muPb';
}

function tagLines(bytes: Uint8Array, at: number, size: number): [string, string][] {
    let region = bytes.subarray(Math.min(at, bytes.length), Math.min(bytes.length, at + Math.min(size, 65536)));
    if (region[0] !== 0x23) {
        // the address is not where it should be: find the first `#title` or `#composer` instead
        const text = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 1 << 20)));
        const found = text.search(/#(title|composer|comment|author|date|mucom88)/i);
        if (found < 0) return [];
        region = bytes.subarray(found, Math.min(bytes.length, found + 65536));
    }
    const nul = region.indexOf(0);
    const text = decodeText(nul < 0 ? region : region.subarray(0, nul), 'shift_jis');
    const rows: [string, string][] = [];
    for (const line of text.split(/\r?\n/)) {
        const m = /^#(\S+)\s*(.*)$/.exec(line);
        if (m) rows.push([m[1], m[2].trim()]);
        else if (line.trim() && rows.length) rows[rows.length - 1][1] += `\n${line.trim()}`;
    }
    return rows;
}

export function parseMub(bytes: Uint8Array): AudioProjectInfo {
    if (!looksLikeMub(bytes)) throw new ProjectFormatError('Not a MUCOM88 compiled song (no MUC8 / MUB8 / muPb mark).');
    const magic = tag(bytes, 0);
    const sections: Section[] = [];
    const notes = ['The song is not played: no engine here runs a compiled MUCOM88 file.'];
    let info: [string, string][] = [];
    const head: [string, string][] = [['Form', magic], ['File size', fileSizeLabel(bytes.length)]];
    if (magic === 'muPb') {
        head.push(
            ['Format version', tag(bytes, 4)],
            ['Sound chips', String(bytes[9])],
            ['Parts', String(u16(bytes, 0x0a))],
            ['Pages', String(u16(bytes, 0x0c))],
            ['Instrument sets', String(u16(bytes, 0x0e))],
            ['PCM sets', String(u16(bytes, 0x10))],
        );
        info = tagLines(bytes, u32(bytes, 0x12), u32(bytes, 0x16));
    } else {
        head.push(
            ['Data offset', `0x${hex(u32(bytes, 4), 4)}`],
            ['Data size', `${u32(bytes, 8)} bytes`],
            ['PCM size', `${u32(bytes, 0x18)} bytes`],
            ['Jump line', String(u16(bytes, 0x1e))],
        );
        info = tagLines(bytes, u32(bytes, 0x0c), u32(bytes, 0x10));
    }
    sections.push({ kind: 'kv', title: 'Song', rows: info.length ? [...info.slice(0, 40), ...head] : head });
    return { format: 'MUCOM88 compiled song', sections, notes };
}
