// Pro Tools session (.ptx, .ptf, .pts): not documented by Avid. What is read
// follows ptformat (https://github.com/zamaudio/ptformat, LGPL), which took the
// format apart: the file is XORed with a 256-byte key made from two header
// bytes, and what comes out is a tree of blocks (0x5a, type, size, content
// type, children). From the tree the viewer reads the session's rate and
// version, the audio files, the regions (name and length), and the audio and
// MIDI tracks' names. Where a region sits on a track is not read: that map
// changed with every version of Pro Tools.

import { cap, fmtNum, ProjectFormatError, type AudioProjectInfo, type Section } from './model';

const PRO_TOOLS_BITCODE = '0010111100101011';
const ZMARK = 0x5a;
const MAX_DEPTH = 48;
const MAX_ATTEMPTS = 4_000_000;

interface Block { type: number; size: number; content: number; offset: number; children: Block[] }

/** The 0x03 byte and the bit string a session starts with. */
export function looksLikeProTools(head: Uint8Array): boolean {
    if (head.length < 0x14 || head[0] !== 0x03) return false;
    for (let i = 0; i < PRO_TOOLS_BITCODE.length; i++) if (head[1 + i] !== PRO_TOOLS_BITCODE.charCodeAt(i)) return false;
    return true;
}

function unxor(file: Uint8Array): Uint8Array {
    const type = file[0x12];
    const value = file[0x13];
    let delta = 0;
    const mul = type === 0x01 ? 53 : type === 0x05 ? 11 : 0;
    if (!mul) throw new ProjectFormatError(`Unknown Pro Tools encryption type ${type}.`);
    for (let i = 0; i < 256; i++) {
        if (((i * mul) & 0xff) === value) { delta = type === 0x05 ? -i : i; break; }
    }
    const key = new Uint8Array(256);
    for (let i = 0; i < 256; i++) key[i] = (i * delta) & 0xff;
    const out = new Uint8Array(file.length);
    out.set(file.subarray(0, 0x14));
    for (let i = 0x14; i < file.length; i++) out[i] = file[i] ^ key[type === 0x01 ? i & 0xff : (i >>> 12) & 0xff];
    return out;
}

class Session {
    attempts = 0;
    constructor(readonly d: Uint8Array, readonly big: boolean) {}
    u8(o: number) { return o >= 0 && o < this.d.length ? this.d[o] : 0; }
    u16(o: number) { return this.big ? (this.u8(o) << 8) | this.u8(o + 1) : (this.u8(o + 1) << 8) | this.u8(o); }
    u32(o: number) {
        return this.big
            ? ((this.u8(o) * 0x1000000) + (this.u8(o + 1) << 16) + (this.u8(o + 2) << 8) + this.u8(o + 3))
            : ((this.u8(o + 3) * 0x1000000) + (this.u8(o + 2) << 16) + (this.u8(o + 1) << 8) + this.u8(o));
    }
    /** `n` bytes (1..5) little-endian: how a region's three points are stored whatever the file's order. */
    le(o: number, n: number) {
        let v = 0;
        for (let i = n - 1; i >= 0; i--) v = v * 256 + this.u8(o + i);
        return v;
    }
    u64(o: number) {
        const hi = this.u32(this.big ? o : o + 4);
        const lo = this.u32(this.big ? o + 4 : o);
        return hi * 0x100000000 + lo;
    }
    str(o: number): string {
        const n = this.u32(o);
        if (n > 4096 || o + 4 + n > this.d.length) return '';
        let s = '';
        for (let i = 0; i < n; i++) s += String.fromCharCode(this.d[o + 4 + i]);
        return s;
    }
    block(pos: number, parent: Block | null, depth: number): Block | null {
        if (++this.attempts > MAX_ATTEMPTS || depth > MAX_DEPTH) return null;
        if (this.u8(pos) !== ZMARK) return null;
        const max = parent ? parent.size + parent.offset : this.d.length;
        const b: Block = { type: this.u16(pos + 1), size: this.u32(pos + 3), content: this.u16(pos + 7), offset: pos + 7, children: [] };
        if (b.size + b.offset > max || (b.type & 0xff00) !== 0) return null;
        let jump = 0;
        for (let i = b.content === 0x1004 ? 13 : 1; i < b.size && pos + i + jump < max; i += jump || 1) {
            const child = this.block(pos + i, b, depth + 1);
            jump = 0;
            if (child) { b.children.push(child); jump = child.size + 7; }
            if (this.attempts > MAX_ATTEMPTS) break;
        }
        return b;
    }
}

function version(s: Session): number {
    const b = s.block(0x1f, null, 0);
    if (!b) return s.u8(0x40) || s.u8(0x3d) || (s.u8(0x3a) ? s.u8(0x3a) + 2 : 0);
    if (b.content === 0x0003) return s.u32(b.offset + 3 + s.str(b.offset + 3).length + 8);
    if (b.content === 0x2067) return 2 + s.u32(b.offset + 20);
    return 0;
}

function threePoints(s: Session, j: number) {
    const [offBytes, lenBytes, startBytes] = s.big
        ? [(s.u8(j + 4) & 0xf0) >> 4, (s.u8(j + 3) & 0xf0) >> 4, (s.u8(j + 2) & 0xf0) >> 4]
        : [(s.u8(j + 1) & 0xf0) >> 4, (s.u8(j + 2) & 0xf0) >> 4, (s.u8(j + 3) & 0xf0) >> 4];
    const take = (at: number, n: number) => (n >= 1 && n <= 5 ? s.le(at, n) : 0);
    const offset = take(j + 5, offBytes);
    const length = take(j + 5 + offBytes, lenBytes);
    const start = take(j + 5 + offBytes + lenBytes, startBytes);
    return { start, offset, length };
}

export function parseProTools(file: Uint8Array): AudioProjectInfo {
    if (!looksLikeProTools(file)) throw new ProjectFormatError('Not a Pro Tools session (no signature).');
    const d = unxor(file);
    const s = new Session(d, d[0x11] !== 0);
    const ver = version(s);
    const blocks: Block[] = [];
    for (let i = 20; i < d.length && s.attempts <= MAX_ATTEMPTS;) {
        const b = s.block(i, null, 0);
        if (b) blocks.push(b);
        i += b && b.size ? b.size + 7 : 1;
    }

    let rate = 0;
    for (const b of blocks) if (b.content === 0x1028) rate = s.u32(b.offset + 4);

    const audioFiles: string[][] = [];
    for (const b of blocks) {
        if (b.content !== 0x1004) continue;
        const count = s.u32(b.offset + 2);
        for (const c of b.children) {
            if (c.content !== 0x103a) continue;
            let pos = c.offset + 11;
            for (let n = 0; pos < c.offset + c.size && n < count && audioFiles.length < 5000; n++) {
                const name = s.str(pos);
                pos += name.length + 4;
                let kind = '';
                for (let i = 0; i < 4; i++) kind += String.fromCharCode(s.u8(pos + i));
                pos += 9;
                if (/\.grp$|Audio Files|Fade Files/.test(name)) continue;
                const audio = /^(WAVE|EVAW|AIFF|FFIA|fFXM|MXFf|Sd2f|f2dS)/.test(kind) || (kind.charCodeAt(0) === 0 && /\.(wav|aif|aiff|mxf)$/i.test(name));
                if (audio) audioFiles.push([name, kind.replace(/\0/g, '')]);
            }
        }
    }

    const regions: string[][] = [];
    for (const b of blocks) {
        if (b.content !== 0x100b && b.content !== 0x262a) continue;
        for (const c of b.children) {
            if ((c.content !== 0x1008 && c.content !== 0x2629) || regions.length >= 20000) continue;
            let j = c.offset + 11;
            const name = s.str(j);
            j += name.length + 4;
            const { start, length } = threePoints(s, j);
            const sec = rate ? (v: number) => fmtNum(v / rate, 3) : () => '';
            regions.push([name, sec(start), sec(length), String(length)]);
        }
    }

    const audioTracks: string[][] = [];
    for (const b of blocks) {
        if (b.content !== 0x1015) continue;
        for (const c of b.children) {
            if (c.content !== 0x1014 || audioTracks.length >= 2000) continue;
            let j = c.offset + 2;
            const name = s.str(j);
            j += name.length + 5;
            audioTracks.push([name, String(Math.min(s.u32(j), 64))]);
        }
    }
    const audioNames = new Set(audioTracks.map((t) => t[0]));
    const midiTracks: string[] = [];
    for (const b of blocks) {
        if (b.content !== 0x2519) continue;
        for (const c of b.children) {
            if (c.content !== 0x251a || midiTracks.length >= 2000) continue;
            const name = s.str(c.offset + 4);
            // the list holds the audio tracks too (ptformat drops them the same way)
            if (!audioNames.has(name)) midiTracks.push(name);
        }
    }

    const sections: Section[] = [{
        kind: 'kv',
        title: 'Session',
        rows: [
            ['Pro Tools version', ver ? String(ver) : ''],
            ['Sample rate', rate ? `${rate} Hz` : ''],
            ['Byte order', s.big ? 'big endian' : 'little endian'],
            ['Audio files', String(audioFiles.length)],
            ['Regions', String(regions.length)],
            ['Audio tracks', String(audioTracks.length)],
            ['MIDI tracks', String(midiTracks.length)],
        ].filter(([, v]) => v) as [string, string][],
    }];
    if (audioTracks.length) sections.push({ kind: 'table', title: 'Audio tracks', columns: ['Name', 'Channels'], rows: cap(audioTracks) });
    if (midiTracks.length) sections.push({ kind: 'table', title: 'MIDI tracks', columns: ['Name'], rows: cap(midiTracks.map((n) => [n])) });
    if (regions.length) sections.push({ kind: 'table', title: 'Regions', columns: ['Name', 'Start (s)', 'Length (s)', 'Length (samples)'], rows: cap(regions) });
    if (audioFiles.length) sections.push({ kind: 'table', title: 'Audio files', columns: ['File', 'Type'], rows: cap(audioFiles) });
    const notes = ['Where a region sits on a track is not read: that map differs in every version of Pro Tools.'];
    if (s.attempts > MAX_ATTEMPTS) notes.push('The block tree was cut: the file is larger than the reader walks.');
    if (!rate) notes.push('The sample rate was not found, so region times are not shown.');
    return { format: 'Pro Tools session', sections, notes };
}
