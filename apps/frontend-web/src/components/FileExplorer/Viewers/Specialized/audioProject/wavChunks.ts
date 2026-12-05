// The chunks of a WAV that tools put there and a player ignores: ACID's loop
// description (`acid`, `strc`), the Broadcast Wave header (`bext`, `iXML`),
// ADM metadata (`axml` with `chna`, in a BW64 / RF64 file), the Ambisonic
// B-format marks of an `.amb` file, and the sampler and cue chunks. The file
// is walked chunk by chunk with Range reads, so the audio itself (the `data`
// chunk, gigabytes in a BW64 mix) is skipped, never downloaded.

import { readRange } from '../../../../../lib/rangeBuffer';
import { codecName, parseFmt } from '../audioExtra/wav';
import { cap, decodeText, fieldText, fmtNum, hex, ProjectFormatError, type AudioProjectInfo, type Section } from './model';

const HEAD_BYTES = 256 * 1024;
const MAX_CHUNKS = 300;
const MAX_BODY = 4 * 1024 * 1024;
const WANTED = new Set(['fmt ', 'fact', 'bext', 'acid', 'strc', 'smpl', 'inst', 'cue ', 'LIST', 'axml', 'chna', 'iXML', 'ds64', 'cart', 'levl', 'PEAK', 'disp']);
/** The chunks whose presence in the head makes a `.wav` this family's. */
const SNIFF_TAGS = new Set(['acid', 'strc', 'axml', 'chna']);

const ACID_TYPES: [number, string][] = [[0x01, 'one shot'], [0x02, 'root note set'], [0x04, 'stretch'], [0x08, 'disk based'], [0x10, 'acidizer']];
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const AMBISONIC_GUIDS: Record<string, string> = {
    '00000001-0721-11d3-8644-c8c1ca000000': 'Ambisonic B-format, PCM',
    '00000003-0721-11d3-8644-c8c1ca000000': 'Ambisonic B-format, float',
};

const le32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const le16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const lef32 = (b: Uint8Array, o: number) => new DataView(b.buffer, b.byteOffset + o, 4).getFloat32(0, true);
const le64 = (b: Uint8Array, o: number) => le32(b, o + 4) * 0x100000000 + le32(b, o);
const tag4 = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

function guid(b: Uint8Array, o: number): string {
    const h = (from: number, n: number, reverse: boolean) => {
        const part = Array.from(b.subarray(o + from, o + from + n));
        return (reverse ? part.reverse() : part).map((x) => hex(x)).join('').toLowerCase();
    };
    return `${h(0, 4, true)}-${h(4, 2, true)}-${h(6, 2, true)}-${h(8, 2, false)}-${h(10, 6, false)}`;
}

/** A WAV whose head has a chunk this family shows (an ACID loop, ADM metadata or a channel assignment), or a BW64 file. */
export function sniffWavChunks(head: Uint8Array): boolean {
    if (head.length < 20 || tag4(head, 8) !== 'WAVE') return false;
    const form = tag4(head, 0);
    if (form === 'BW64') return true;
    if (form !== 'RIFF' && form !== 'RF64') return false;
    let p = 12;
    for (let n = 0; n < 64 && p + 8 <= head.length; n++) {
        const id = tag4(head, p);
        if (SNIFF_TAGS.has(id)) return true;
        if (id === 'data') return false;
        const size = le32(head, p + 4);
        p += 8 + size + (size & 1);
    }
    return false;
}

interface Chunk { id: string; at: number; size: number; body?: Uint8Array }

async function readChunks(url: string, signal?: AbortSignal): Promise<{ form: string; total: number | null; chunks: Chunk[] }> {
    const first = await readRange(url, 0, HEAD_BYTES, { signal });
    const head = first.bytes;
    const total = first.totalBytes;
    if (head.length < 12) throw new ProjectFormatError('Not a WAV file (too short).');
    const form = tag4(head, 0);
    if ((form !== 'RIFF' && form !== 'RF64' && form !== 'BW64') || tag4(head, 8) !== 'WAVE') throw new ProjectFormatError('Not a WAV file (no RIFF/WAVE header).');
    const fetchAt = async (start: number, len: number): Promise<Uint8Array> => {
        if (start + len <= head.length) return head.subarray(start, start + len);
        return (await readRange(url, start, start + len, { signal })).bytes;
    };
    const chunks: Chunk[] = [];
    let dataSize64 = 0;
    let p = 12;
    while (chunks.length < MAX_CHUNKS) {
        if (total !== null && p + 8 > total) break;
        const hdr = await fetchAt(p, 8);
        if (hdr.length < 8) break;
        const id = tag4(hdr, 0);
        let size = le32(hdr, 4);
        if (size === 0xffffffff && id === 'data' && dataSize64) size = dataSize64;
        const chunk: Chunk = { id, at: p, size };
        if (WANTED.has(id) && size <= MAX_BODY) {
            chunk.body = (await fetchAt(p + 8, size)).slice();
            if (id === 'ds64' && chunk.body.length >= 16) dataSize64 = le64(chunk.body, 8);
        }
        chunks.push(chunk);
        p += 8 + size + (size & 1);
    }
    return { form, total, chunks };
}

function describeFmt(body: Uint8Array): { rows: [string, string][]; ambisonic: string } {
    const f = parseFmt(body, 0, body.length);
    const rows: [string, string][] = [
        ['Codec', f.tag === 0xfffe ? `extensible, ${codecName(f.subTag)}` : codecName(f.tag)],
        ['Channels', String(f.channels)],
        ['Sample rate', `${f.sampleRate} Hz`],
        ['Bits per sample', String(f.bits)],
    ];
    let ambisonic = '';
    if (f.tag === 0xfffe && body.length >= 40) {
        const valid = le16(body, 18);
        const mask = le32(body, 20);
        const sub = guid(body, 24);
        rows.push(['Channel mask', `0x${hex(mask, 8)}`], ['Valid bits', String(valid)]);
        ambisonic = AMBISONIC_GUIDS[sub] ?? '';
        rows.push(['Sub-format', ambisonic || sub]);
    }
    return { rows, ambisonic };
}

function bextRows(b: Uint8Array): [string, string][] {
    const rows: [string, string][] = [
        ['Description', fieldText(b, 0, 256)],
        ['Originator', fieldText(b, 256, 32)],
        ['Originator reference', fieldText(b, 288, 32)],
        ['Origination date', fieldText(b, 320, 10)],
        ['Origination time', fieldText(b, 330, 8)],
    ];
    if (b.length >= 346) rows.push(['Time reference (samples)', String(le64(b, 338))], ['BWF version', String(le16(b, 346))]);
    if (b.length > 602) rows.push(['Coding history', fieldText(b, 602, b.length - 602)]);
    return rows.filter(([, v]) => v);
}

function acidRows(b: Uint8Array): [string, string][] {
    if (b.length < 24) return [];
    const flags = le32(b, 0);
    const type = ACID_TYPES.filter(([bit]) => flags & bit).map(([, n]) => n).join(', ');
    const root = le16(b, 4);
    const beats = le32(b, 12);
    return [
        ['Type', type || 'loop'],
        ['Root note', flags & 0x02 ? `${NOTE_NAMES[root % 12]}${Math.floor(root / 12) - 1} (MIDI ${root})` : ''],
        ['Beats', String(beats)],
        ['Meter', `${le16(b, 20)}/${le16(b, 18)}`],
        ['Tempo', `${fmtNum(lef32(b, 20), 3)} BPM`],
    ].filter(([, v]) => v) as [string, string][];
}

const ADM_TAGS = ['audioProgramme', 'audioContent', 'audioObject', 'audioPackFormat', 'audioChannelFormat', 'audioTrackFormat', 'audioTrackUID'];

function admSections(xml: string): Section[] {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror') || !doc.documentElement) return [{ kind: 'text', title: 'axml', text: xml.slice(0, 200_000) }];
    const sections: Section[] = [];
    for (const tag of ADM_TAGS) {
        const els = Array.from(doc.getElementsByTagNameNS('*', tag)).slice(0, 3000);
        if (els.length === 0) continue;
        const rows = els.map((e) => [
            e.getAttribute(`${tag}ID`) ?? e.getAttribute('UID') ?? e.getAttribute(`${tag}Id`) ?? '',
            e.getAttribute(`${tag}Name`) ?? e.getAttribute('typeLabel') ?? '',
            [e.getAttribute('typeLabel') && e.getAttribute(`${tag}Name`) ? `type ${e.getAttribute('typeLabel')}` : '', e.getAttribute('start') ? `start ${e.getAttribute('start')}` : '', e.getAttribute('duration') ? `duration ${e.getAttribute('duration')}` : ''].filter(Boolean).join('  '),
        ]);
        sections.push({ kind: 'table', title: tag, columns: ['ID', 'Name', 'Details'], rows });
    }
    sections.push({ kind: 'text', title: 'axml', text: xml.slice(0, 200_000) });
    return sections;
}

function chnaRows(b: Uint8Array): string[][] {
    if (b.length < 4) return [];
    const uids = Math.min(le16(b, 2), Math.floor((b.length - 4) / 40), 5000);
    const rows: string[][] = [];
    for (let i = 0; i < uids; i++) {
        const o = 4 + i * 40;
        rows.push([String(le16(b, o)), fieldText(b, o + 2, 12), fieldText(b, o + 14, 14), fieldText(b, o + 28, 11)]);
    }
    return rows;
}

export async function readWavInfo(url: string, filename: string, signal?: AbortSignal): Promise<AudioProjectInfo> {
    const { form, total, chunks } = await readChunks(url, signal);
    const sections: Section[] = [];
    const notes: string[] = [];
    const body = (id: string) => chunks.find((c) => c.id === id)?.body;
    let ambisonic = '';

    const fmt = body('fmt ');
    const data = chunks.find((c) => c.id === 'data');
    const kv: [string, string][] = [['Container', form === 'RIFF' ? 'RIFF WAVE' : form]];
    if (fmt) {
        const d = describeFmt(fmt);
        ambisonic = d.ambisonic;
        kv.push(...d.rows);
        const f = parseFmt(fmt, 0, fmt.length);
        if (data && f.blockAlign) kv.push(['Duration', `${fmtNum(data.size / f.blockAlign / f.sampleRate, 3)} s`]);
        if (/\.amb$/i.test(filename) || ambisonic || [4, 9, 16, 25].includes(f.channels)) {
            const order = Math.round(Math.sqrt(f.channels)) - 1;
            if (Number.isInteger(Math.sqrt(f.channels))) kv.push(['Ambisonic order', `${order} (${f.channels} channels${order === 1 ? ': W X Y Z' : ''})`]);
        }
    }
    if (total !== null) kv.push(['File size', `${total} bytes`]);
    sections.push({ kind: 'kv', title: 'Audio', rows: kv });

    const acid = body('acid');
    if (acid) sections.push({ kind: 'kv', title: 'ACID loop', rows: acidRows(acid) });
    const strc = body('strc');
    if (strc && strc.length >= 24) {
        const count = le32(strc, 20);
        sections.push({ kind: 'kv', title: 'ACID stretch', rows: [['Slices', String(count)], ['Chunk size', `${strc.length} bytes`]] });
    }
    const bext = body('bext');
    if (bext) sections.push({ kind: 'kv', title: 'Broadcast Wave (bext)', rows: bextRows(bext) });
    const smpl = body('smpl');
    if (smpl && smpl.length >= 36) {
        const loops = le32(smpl, 28);
        const rows: string[][] = [];
        for (let i = 0; i < Math.min(loops, 100) && 36 + (i + 1) * 24 <= smpl.length; i++) {
            const o = 36 + i * 24;
            rows.push([String(i), String(le32(smpl, o + 4)), String(le32(smpl, o + 8)), String(le32(smpl, o + 12))]);
        }
        sections.push({ kind: 'kv', title: 'Sampler (smpl)', rows: [['MIDI unity note', String(le32(smpl, 12))], ['Loops', String(loops)]] });
        if (rows.length) sections.push({ kind: 'table', title: 'Sampler loops', columns: ['#', 'Type', 'Start', 'End'], rows });
    }
    const cue = body('cue ');
    if (cue && cue.length >= 4) {
        const count = Math.min(le32(cue, 0), Math.floor((cue.length - 4) / 24), 3000);
        const rows: string[][] = [];
        for (let i = 0; i < count; i++) rows.push([String(le32(cue, 4 + i * 24)), String(le32(cue, 4 + i * 24 + 20))]);
        if (rows.length) sections.push({ kind: 'table', title: 'Cue points', columns: ['Id', 'Sample offset'], rows });
    }
    for (const c of chunks) {
        if (c.id !== 'LIST' || !c.body || c.body.length < 4) continue;
        const kind = tag4(c.body, 0);
        const rows: string[][] = [];
        let p = 4;
        while (p + 8 <= c.body.length && rows.length < 3000) {
            const id = tag4(c.body, p);
            const size = le32(c.body, p + 4);
            const text = id === 'labl' || id === 'note' || id === 'ltxt' ? (id === 'ltxt' ? '' : `${le32(c.body, p + 8)}: ${fieldText(c.body, p + 12, size - 4)}`) : fieldText(c.body, p + 8, size);
            if (text) rows.push([id, text]);
            p += 8 + size + (size & 1);
        }
        if (rows.length) sections.push({ kind: 'table', title: `LIST ${kind}`, columns: ['Id', 'Text'], rows: cap(rows) });
    }
    const chna = body('chna');
    if (chna) sections.push({ kind: 'table', title: 'Track assignment (chna)', columns: ['Track', 'Track UID', 'Track format', 'Pack format'], rows: chnaRows(chna) });
    const axml = body('axml');
    if (axml) sections.push(...admSections(decodeText(axml)));
    else if (chunks.some((c) => c.id === 'axml')) notes.push('The axml chunk is larger than the viewer reads.');
    const ixml = body('iXML');
    if (ixml) sections.push({ kind: 'text', title: 'iXML', text: decodeText(ixml).slice(0, 200_000) });

    sections.push({
        kind: 'table',
        title: 'Chunks',
        columns: ['Id', 'Offset', 'Size'],
        rows: cap(chunks.map((c) => [c.id, String(c.at), String(c.size)])),
    });
    const hasAdm = !!axml || !!chna;
    const format = hasAdm ? 'ADM Broadcast Wave' : acid ? 'ACID loop (WAV)' : ambisonic || /\.amb$/i.test(filename) ? 'Ambisonic B-format (WAV)' : bext ? 'Broadcast Wave' : 'WAV';
    return { format, sections, notes, audio: true };
}
