// TAS movies and demo recordings: FCEUX .fm2 (text), BizHawk .bk2 (a zip),
// Snes9x .smv, VisualBoyAdvance .vbm, Mupen64 .m64, Doom .lmp demos.
// Headers are read; the controller input is drawn as a strip over time.

import { fail, hasMagic, hex, readAll, utf8, view, type Io } from './binary';
import { kv, type Report, type Section, type StripRow } from './report';
import { listZip, readZipEntry } from './zip';

const MAX_FRAMES = 1_500_000;
const MAX_BYTES = 128 * 1024 * 1024;

const stripFrom = (labels: string[], frames: number, bit: (row: number, frame: number) => boolean): Section => ({
    kind: 'strip',
    title: 'input',
    frames,
    rows: labels.map((label, r): StripRow => {
        const bits = new Uint8Array(frames);
        for (let f = 0; f < frames; f++) bits[f] = bit(r, f) ? 1 : 0;
        return { label, bits };
    }),
});

function fm2(text: string): Report {
    const head: [string, string][] = [];
    const frames: string[] = [];
    for (const line of text.split(/\r\n|\r|\n/)) {
        if (line.startsWith('|')) { if (frames.length < MAX_FRAMES) frames.push(line); continue; }
        const sp = line.indexOf(' ');
        if (sp > 0) head.push([line.slice(0, sp), line.slice(sp + 1)]);
    }
    if (!head.some(([k]) => k === 'version') && !frames.length) fail('not an FM2 movie');
    // |commands|port0|port1|port2|: the first controller is field 2 of the split line.
    const port0 = frames.map((l) => l.split('|')[2] ?? '');
    const sections: Section[] = [kv(undefined, [['frames', frames.length], ...head.filter(([k]) => k !== 'comment' && k !== 'subtitle').slice(0, 24)])];
    const notes = head.filter(([k]) => k === 'comment' || k === 'subtitle').map(([k, v]) => `${k}: ${v}`);
    if (notes.length) sections.push({ kind: 'text', title: 'comments', text: notes.join('\n') });
    if (frames.length) sections.push(stripFrom(['Right', 'Left', 'Down', 'Up', 'Start', 'Select', 'B', 'A'], frames.length, (r, f) => { const c = port0[f]?.[r]; return !!c && c !== '.' && c !== ' '; }));
    return { summary: `FM2 / ${frames.length} frames`, sections };
}

async function bk2(io: Io): Promise<Report> {
    const entries = await listZip(io);
    const find = (n: string) => entries.find((e) => e.name.toLowerCase() === n.toLowerCase());
    const headerEntry = find('Header.txt'), logEntry = find('Input Log.txt');
    if (!headerEntry || !logEntry) fail('not a BizHawk movie (Header.txt / Input Log.txt missing)');
    const header = utf8(await readZipEntry(io, headerEntry!, 4 * 1024 * 1024));
    const log = utf8(await readZipEntry(io, logEntry!, MAX_BYTES));
    const info: [string, string][] = [];
    for (const l of header.split(/\r\n|\r|\n/)) {
        const sp = l.indexOf(' ');
        if (sp > 0) info.push([l.slice(0, sp), l.slice(sp + 1)]);
    }
    const lines = log.split(/\r\n|\r|\n/);
    const logKey = lines.find((l) => l.startsWith('LogKey:'))?.slice(7) ?? '';
    const frames = lines.filter((l) => l.startsWith('|')).slice(0, MAX_FRAMES);
    const groups = logKey.split('#').filter(Boolean).map((g) => g.split('|').filter(Boolean));
    const sections: Section[] = [kv(undefined, [['frames', frames.length], ...info.filter(([k]) => k !== 'Comment').slice(0, 24)])];
    const fields = frames.map((l) => l.split('|'));
    // Field 0 is empty (before the first bar), 1 the system buttons, 2 the first controller.
    const ctl = fields[0]?.[2] ?? '';
    if (ctl.length) {
        const names = groups[1]?.length === ctl.length ? groups[1] : Array.from(ctl, (_, i) => String(i + 1));
        sections.push(stripFrom(names, frames.length, (r, f) => { const c = fields[f]?.[2]?.[r]; return c !== undefined && c !== '.' && c !== ' ' && c !== '0'; }));
    }
    return { summary: `BK2 / ${info.find(([k]) => k === 'Platform')?.[1] ?? ''} / ${frames.length} frames`, sections };
}

const date = (unix: number) => (unix > 0 && unix < 4e9 ? new Date(unix * 1000).toISOString().slice(0, 19).replace('T', ' ') : '');

function smv(b: Uint8Array): Report {
    const v = view(b);
    const ctl = b[20];
    const players = [0, 1, 2, 3, 4].filter((i) => ctl & (1 << i)).length;
    return {
        summary: `SMV / ${v.getUint32(12, true)} frames`,
        sections: [kv(undefined, [['format', 'Snes9x movie'], ['version', v.getUint32(4, true)], ['recorded', date(v.getUint32(8, true))], ['frames', v.getUint32(12, true)], ['re-records', v.getUint32(16, true)], ['controllers', players], ['starts from', b[21] & 1 ? 'savestate' : 'power on'], ['PAL', b[21] & 2 ? 'yes' : 'no']])],
    };
}

function vbm(b: Uint8Array): Report {
    const v = view(b);
    const type = b[22];
    return {
        summary: `VBM / ${v.getUint32(12, true)} frames`,
        sections: [kv(undefined, [['format', 'VisualBoyAdvance movie'], ['version', v.getUint32(4, true)], ['recorded', date(v.getUint32(8, true))], ['frames', v.getUint32(12, true)], ['re-records', v.getUint32(16, true)], ['system', type & 4 ? 'GBA' : type & 2 ? 'GBC' : type & 1 ? 'GB' : '?'], ['starts from', b[20] & 1 ? 'savestate' : b[20] & 2 ? 'SRAM' : 'power on']])],
    };
}

const N64_BUTTONS = ['D-Right', 'D-Left', 'D-Down', 'D-Up', 'Start', 'Z', 'B', 'A', 'C-Right', 'C-Left', 'C-Down', 'C-Up', 'R', 'L'];

function m64(b: Uint8Array): Report {
    const v = view(b);
    if (b.length < 0x400) fail('truncated M64');
    const samples = v.getUint32(0x18, true);
    const ctlFlags = v.getUint32(0x20, true);
    const players = [0, 1, 2, 3].filter((i) => ctlFlags & (1 << i)).length || b[0x15];
    const stride = 4 * Math.max(1, players);
    const frames = Math.min(Math.floor((b.length - 0x400) / stride), MAX_FRAMES);
    const text = (o: number, n: number) => new TextDecoder().decode(b.subarray(o, o + n)).replace(/\0.*$/s, '');
    const sections: Section[] = [kv(undefined, [['format', 'Mupen64 movie'], ['version', v.getUint32(4, true)], ['recorded', date(v.getUint32(8, true))], ['VI frames', v.getUint32(0xc, true)], ['re-records', v.getUint32(0x10, true)], ['VI per second', b[0x14]], ['controllers', players], ['input samples', samples], ['ROM', text(0xc4, 32)], ['ROM CRC32', hex(v.getUint32(0xe4, true), 8)], ['authors', text(0x222, 222)], ['description', text(0x300, 256)]])];
    if (frames) sections.push(stripFrom(N64_BUTTONS, frames, (r, f) => (v.getUint16(0x400 + f * stride, true) & (1 << r)) !== 0));
    return { summary: `M64 / ${samples} samples`, sections };
}

function lmp(b: Uint8Array): Report {
    if (b.length < 14) fail('too short for a Doom demo');
    const ver = b[0];
    const players = [9, 10, 11, 12].filter((i) => b[i]).length || 1;
    const longtics = ver >= 111 && ver !== 255;
    const tics = Math.max(0, Math.floor((b.length - 13 - 1) / ((longtics ? 5 : 4) * players)));
    const skills = ['I\'m too young to die', 'Hey, not too rough', 'Hurt me plenty', 'Ultra-Violence', 'Nightmare!'];
    return {
        summary: `Doom demo / ${tics} tics`,
        sections: [kv(undefined, [['version', ver], ['skill', `${b[1]} ${skills[b[1]] ?? ''}`.trim()], ['episode', b[2]], ['map', b[3]], ['deathmatch', b[4] === 0 ? 'no' : b[4] === 1 ? 'yes' : 'altdeath'], ['respawn', b[5] ? 'yes' : 'no'], ['fast', b[6] ? 'yes' : 'no'], ['no monsters', b[7] ? 'yes' : 'no'], ['players', players], ['tics', tics], ['time', `${Math.floor(tics / 35 / 60)}:${String(Math.floor(tics / 35) % 60).padStart(2, '0')} (35 tics per second)`]])],
    };
}

export async function describeReplay(io: Io, filename: string): Promise<Report> {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    if (ext === 'bk2') return bk2(io);
    const bytes = await readAll(io, MAX_BYTES);
    switch (ext) {
        case 'fm2': return fm2(utf8(bytes));
        case 'smv': if (!hasMagic(bytes, 'SMV\x1a')) return fail('not an SMV movie'); return smv(bytes);
        case 'vbm': if (!hasMagic(bytes, 'VBM\x1a')) return fail('not a VBM movie'); return vbm(bytes);
        case 'm64': if (!hasMagic(bytes, 'M64\x1a')) return fail('not an M64 movie'); return m64(bytes);
        case 'lmp': return lmp(bytes);
        default: return fail(`unknown movie format .${ext}`);
    }
}

