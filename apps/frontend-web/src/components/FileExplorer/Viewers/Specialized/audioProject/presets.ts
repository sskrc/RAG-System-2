// Plug-in and synth presets as tables of parameters: VST2 .fxp / .fxb
// (Steinberg's vst2.x layout, big endian), VST3 .vstpreset (a list of chunks
// and the XML of its Info chunk), Audio Unit .aupreset (a property list), Vital
// .vital (JSON) and u-he .h2p (key=value lines and a script). A preset that
// is an opaque chunk (a plug-in's own state) is shown by its size and the
// text inside it, not decoded: only the plug-in knows that layout.

import { cap, decodeText, fieldText, fmtNum, hex, ProjectFormatError, type AudioProjectInfo, type Section } from './model';

const MAX_PARAMS = 3000;
const MAX_CHUNK_PEEK = 4096;

const be32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const tag4 = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const beF32 = (b: Uint8Array, o: number) => new DataView(b.buffer, b.byteOffset + o, 4).getFloat32(0, false);

/** Printable runs of at least `min` characters, the way `strings` shows what a state blob holds. */
function printableRuns(bytes: Uint8Array, min = 5, limit = 40): string[] {
    const out: string[] = [];
    let run = '';
    for (const c of bytes) {
        if (c >= 0x20 && c < 0x7f) run += String.fromCharCode(c);
        else {
            if (run.length >= min && out.length < limit) out.push(run);
            run = '';
        }
    }
    if (run.length >= min && out.length < limit) out.push(run);
    return out;
}

function chunkSection(title: string, chunk: Uint8Array): Section[] {
    const head = chunk.subarray(0, MAX_CHUNK_PEEK);
    const text = decodeText(head.subarray(0, 64)).trimStart();
    if (text.startsWith('<?xml') || text.startsWith('<')) return [{ kind: 'text', title, text: decodeText(chunk.subarray(0, 200_000)) }];
    const runs = printableRuns(head);
    return runs.length ? [{ kind: 'text', title: `${title}: strings`, text: runs.join('\n') }] : [];
}

function parseFxp(b: Uint8Array): AudioProjectInfo {
    if (b.length < 28 || tag4(b, 0) !== 'CcnK') throw new ProjectFormatError('Not a VST2 preset (no CcnK header).');
    const magic = tag4(b, 8);
    const sections: Section[] = [];
    const notes: string[] = [];
    const rows: [string, string][] = [
        ['Kind', magic],
        ['Plug-in ID', tag4(b, 16)],
        ['Plug-in version', String(be32(b, 20))],
        ['Format version', String(be32(b, 12))],
    ];
    const program = (at: number): { name: string; params: string[][]; end: number; chunk?: Uint8Array } | null => {
        if (at + 56 > b.length || tag4(b, at) !== 'CcnK') return null;
        const m = tag4(b, at + 8);
        const count = be32(b, at + 24);
        const name = fieldText(b, at + 28, 28);
        if (m === 'FxCk') {
            const n = Math.min(count, Math.floor((b.length - at - 56) / 4), MAX_PARAMS);
            const params: string[][] = [];
            for (let i = 0; i < n; i++) params.push([String(i), fmtNum(beF32(b, at + 56 + i * 4), 6)]);
            return { name, params, end: at + 56 + count * 4 };
        }
        if (m === 'FPCh') {
            const size = be32(b, at + 56);
            const chunk = b.subarray(at + 60, Math.min(b.length, at + 60 + size));
            return { name, params: [], end: at + 60 + size, chunk };
        }
        return null;
    };
    if (magic === 'FxCk' || magic === 'FPCh') {
        const p = program(0);
        if (p) {
            rows.push(['Program name', p.name]);
            if (p.params.length) sections.push({ kind: 'table', title: 'Parameters', columns: ['#', 'Value'], rows: cap(p.params) });
            if (p.chunk) {
                rows.push(['State size', `${p.chunk.length} bytes`]);
                sections.push(...chunkSection('State', p.chunk));
                notes.push('The preset holds the plug-in\'s own state; only the plug-in can decode it.');
            }
        }
    } else if (magic === 'FxBk' || magic === 'FBCh') {
        const programs = be32(b, 24);
        rows.push(['Programs', String(programs)], ['Current program', String(be32(b, 28))]);
        if (magic === 'FxBk') {
            const list: string[][] = [];
            let at = 156;
            for (let i = 0; i < programs && i < 4096; i++) {
                const p = program(at);
                if (!p) break;
                list.push([String(i), p.name, String(p.params.length)]);
                at = p.end;
            }
            sections.push({ kind: 'table', title: 'Programs', columns: ['#', 'Name', 'Parameters'], rows: cap(list) });
            const first = program(156);
            if (first && first.params.length) sections.push({ kind: 'table', title: 'Parameters of the first program', columns: ['#', 'Value'], rows: cap(first.params) });
        } else {
            const size = be32(b, 156);
            const chunk = b.subarray(160, Math.min(b.length, 160 + size));
            rows.push(['State size', `${chunk.length} bytes`]);
            sections.push(...chunkSection('State', chunk));
            notes.push('The bank holds the plug-in\'s own state; only the plug-in can decode it.');
        }
    } else {
        throw new ProjectFormatError(`Unknown VST2 preset kind "${magic}".`);
    }
    sections.unshift({ kind: 'kv', title: 'Preset', rows });
    return { format: magic === 'FxBk' || magic === 'FBCh' ? 'VST2 bank (.fxb)' : 'VST2 preset (.fxp)', sections, notes };
}

function xmlRows(text: string, title: string): Section[] {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const root = doc.documentElement;
    if (!root || doc.querySelector('parsererror')) return [{ kind: 'text', title, text: text.slice(0, 200_000) }];
    const attrs = (e: Element) => Array.from(e.attributes).map((a) => `${a.name}=${a.value}`).join('  ');
    const sections: Section[] = [{ kind: 'kv', title, rows: [['Element', root.localName], ...Array.from(root.attributes).map((a): [string, string] => [a.name, a.value])] }];
    const rows: string[][] = [];
    const visit = (e: Element, depth: number) => {
        if (rows.length >= MAX_PARAMS || depth > 6) return;
        for (const c of Array.from(e.children)) {
            rows.push([c.localName, attrs(c) || (c.children.length ? '' : (c.textContent ?? '').trim().slice(0, 200))]);
            visit(c, depth + 1);
        }
    };
    visit(root, 0);
    if (rows.length) sections.push({ kind: 'table', title: 'Contents', columns: ['Element', 'Attributes'], rows });
    return sections;
}

function parseVstPreset(b: Uint8Array): AudioProjectInfo {
    const head = decodeText(b.subarray(0, 64)).trimStart();
    if (head.startsWith('<')) return { format: 'Plug-in preset (XML)', sections: xmlRows(decodeText(b), 'Preset'), notes: [] };
    if (b.length < 48 || tag4(b, 0) !== 'VST3') throw new ProjectFormatError('Not a VST3 preset (no VST3 header).');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const version = dv.getUint32(4, true);
    const classId = fieldText(b, 8, 32);
    const listOffset = Number(dv.getBigUint64(40, true));
    const sections: Section[] = [];
    const chunks: string[][] = [];
    const notes: string[] = [];
    if (listOffset + 8 <= b.length && tag4(b, listOffset) === 'List') {
        const count = Math.min(dv.getUint32(listOffset + 4, true), 64);
        for (let i = 0; i < count; i++) {
            const at = listOffset + 8 + i * 20;
            if (at + 20 > b.length) break;
            const id = tag4(b, at);
            const off = Number(dv.getBigUint64(at + 4, true));
            const size = Number(dv.getBigUint64(at + 12, true));
            chunks.push([id, String(off), String(size)]);
            if (id === 'Info' && off + size <= b.length) sections.push(...xmlRows(decodeText(b.subarray(off, off + size)), 'Info'));
        }
    } else notes.push('The chunk list is outside the file.');
    sections.unshift({ kind: 'kv', title: 'Preset', rows: [['Class ID', classId], ['Format version', String(version)], ['File size', `${b.length} bytes`]] });
    if (chunks.length) sections.push({ kind: 'table', title: 'Chunks', columns: ['Id', 'Offset', 'Size'], rows: chunks });
    notes.push('The Comp and Cont chunks are the plug-in\'s own state; only the plug-in can decode them.');
    return { format: 'VST3 preset', sections, notes };
}

// ---- property lists (Audio Unit presets)

type Plist = string | number | boolean | Uint8Array | Date | Plist[] | { [k: string]: Plist };

function xmlPlist(text: string): Plist {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new ProjectFormatError('The property list is not valid XML.');
    let budget = 200_000;
    const node = (e: Element, depth: number): Plist => {
        if (--budget < 0 || depth > 40) return '';
        switch (e.localName) {
            case 'dict': {
                const out: { [k: string]: Plist } = {};
                const kids = Array.from(e.children);
                for (let i = 0; i + 1 < kids.length; i += 2) out[kids[i].textContent ?? ''] = node(kids[i + 1], depth + 1);
                return out;
            }
            case 'array': return Array.from(e.children).map((c) => node(c, depth + 1));
            case 'integer': return Number.parseInt(e.textContent ?? '0', 10);
            case 'real': return Number.parseFloat(e.textContent ?? '0');
            case 'true': return true;
            case 'false': return false;
            case 'data': {
                try { return Uint8Array.from(atob((e.textContent ?? '').replace(/\s+/g, '')), (c) => c.charCodeAt(0)); } catch { return new Uint8Array(0); }
            }
            case 'date': return new Date(e.textContent ?? '');
            default: return e.textContent ?? '';
        }
    };
    const root = doc.documentElement.children[0];
    if (!root) throw new ProjectFormatError('The property list is empty.');
    return node(root, 0);
}

function binaryPlist(b: Uint8Array): Plist {
    if (b.length < 40) throw new ProjectFormatError('The binary property list is truncated.');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const t = b.length - 32;
    const offSize = b[t + 6];
    const refSize = b[t + 7];
    const count = Number(dv.getBigUint64(t + 8, false));
    const top = Number(dv.getBigUint64(t + 16, false));
    const tableAt = Number(dv.getBigUint64(t + 24, false));
    if (!offSize || !refSize || count > 200000 || tableAt + count * offSize > t) throw new ProjectFormatError('The binary property list is damaged.');
    const readInt = (at: number, n: number) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[at + i]; return v; };
    let budget = 200_000;
    const obj = (i: number, depth: number): Plist => {
        if (--budget < 0 || depth > 40 || i >= count) return '';
        const at = readInt(tableAt + i * offSize, offSize);
        const marker = b[at];
        const kind = marker >> 4;
        let n = marker & 0xf;
        let p = at + 1;
        if ((kind === 0x4 || kind === 0x5 || kind === 0x6 || kind === 0xa || kind === 0xd) && n === 0xf) {
            const len = 1 << (b[p] & 0xf);
            n = readInt(p + 1, len);
            p += 1 + len;
        }
        switch (kind) {
            case 0x0: return marker === 0x09;
            case 0x1: return readInt(p, 1 << n);
            case 0x2: return n === 2 ? dv.getFloat32(p, false) : dv.getFloat64(p, false);
            case 0x3: return new Date(978307200000 + dv.getFloat64(p, false) * 1000);
            case 0x4: return b.slice(p, p + n);
            case 0x5: return decodeText(b.subarray(p, p + n), 'latin1');
            case 0x6: return decodeText(b.subarray(p, p + n * 2), 'utf-16be');
            case 0xa: return Array.from({ length: Math.min(n, 100000) }, (_, k) => obj(readInt(p + k * refSize, refSize), depth + 1));
            case 0xd: {
                const out: { [k: string]: Plist } = {};
                for (let k = 0; k < Math.min(n, 100000); k++) {
                    const key = obj(readInt(p + k * refSize, refSize), depth + 1);
                    out[String(key)] = obj(readInt(p + (n + k) * refSize, refSize), depth + 1);
                }
                return out;
            }
            default: return '';
        }
    };
    return obj(top, 0);
}

const fourCC = (n: number): string => {
    const s = [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].map((c) => String.fromCharCode(c)).join('');
    return /^[\x20-\x7e]{4}$/.test(s) ? `${s} (0x${hex(n >>> 0, 8)})` : String(n);
};

function flatten(value: Plist, path: string, rows: string[][]): void {
    if (rows.length >= MAX_PARAMS) return;
    if (Array.isArray(value)) {
        value.forEach((v, i) => flatten(v, `${path}[${i}]`, rows));
    } else if (value instanceof Uint8Array) {
        rows.push([path, `${value.length} bytes of data`]);
    } else if (value instanceof Date) {
        rows.push([path, Number.isNaN(value.getTime()) ? '' : value.toISOString()]);
    } else if (typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) flatten(v, path ? `${path}.${k}` : k, rows);
    } else {
        rows.push([path, typeof value === 'number' ? fmtNum(value, 6) : String(value)]);
    }
}

function parseAuPreset(b: Uint8Array): AudioProjectInfo {
    const isBinary = b.length > 8 && tag4(b, 0) === 'bpli' && tag4(b, 4).startsWith('st00');
    const root = isBinary ? binaryPlist(b) : xmlPlist(decodeText(b));
    if (typeof root !== 'object' || Array.isArray(root) || root instanceof Uint8Array || root instanceof Date) throw new ProjectFormatError('The preset is not a property list dictionary.');
    const rows: [string, string][] = [];
    for (const key of ['name', 'manufacturer', 'type', 'subtype', 'version', 'AU version']) {
        const v = root[key];
        if (typeof v === 'string') rows.push([key, v]);
        else if (typeof v === 'number') rows.push([key, key === 'manufacturer' || key === 'type' || key === 'subtype' ? fourCC(v) : fmtNum(v)]);
    }
    const sections: Section[] = [{ kind: 'kv', title: 'Preset', rows }];
    const table: string[][] = [];
    flatten(root, '', table);
    sections.push({ kind: 'table', title: 'Contents', columns: ['Key', 'Value'], rows: table });
    const state = root.data;
    return {
        format: 'Audio Unit preset',
        sections,
        notes: state instanceof Uint8Array ? ['The "data" entry is the plug-in\'s own state; only the plug-in can decode it.'] : [],
    };
}

function parseVital(b: Uint8Array): AudioProjectInfo {
    let json: Record<string, unknown>;
    try { json = JSON.parse(decodeText(b)) as Record<string, unknown>; } catch { throw new ProjectFormatError('The Vital preset is not valid JSON.'); }
    const rows: [string, string][] = [];
    for (const key of ['preset_name', 'author', 'preset_style', 'synth_version', 'comments']) {
        const v = json[key];
        if (typeof v === 'string' && v) rows.push([key, v]);
    }
    const sections: Section[] = [{ kind: 'kv', title: 'Preset', rows }];
    const settings = json.settings as Record<string, unknown> | undefined;
    if (settings && typeof settings === 'object') {
        const mods = settings.modulations;
        if (Array.isArray(mods)) {
            const list = mods.filter((m): m is Record<string, unknown> => !!m && typeof m === 'object' && typeof (m as Record<string, unknown>).source === 'string' && !!(m as Record<string, unknown>).destination)
                .map((m) => [String(m.source), String(m.destination)]);
            if (list.length) sections.push({ kind: 'table', title: 'Modulation routes', columns: ['Source', 'Destination'], rows: cap(list) });
        }
        const params: string[][] = [];
        for (const [k, v] of Object.entries(settings)) {
            if (typeof v === 'number') params.push([k, fmtNum(v, 5)]);
            if (params.length >= MAX_PARAMS) break;
        }
        sections.push({ kind: 'table', title: 'Parameters', columns: ['Name', 'Value'], rows: params });
        const wavetables = settings.wavetables;
        if (Array.isArray(wavetables)) rows.push(['wavetables', String(wavetables.length)]);
    }
    return { format: 'Vital preset', sections, notes: [] };
}

function parseH2p(b: Uint8Array): AudioProjectInfo {
    const text = decodeText(b);
    const sections: Section[] = [];
    const meta = /\/\*@Meta([\s\S]*?)\*\//.exec(text);
    if (meta) {
        const rows: [string, string][] = [];
        let key = '';
        let value: string[] = [];
        const flush = () => { if (key) rows.push([key, value.join(' ').trim()]); key = ''; value = []; };
        for (const line of meta[1].split(/\r?\n/)) {
            const t = line.trim();
            if (/^[A-Za-z ]+:$/.test(t)) { flush(); key = t.slice(0, -1); }
            else if (t && key) value.push(t.replace(/^'|'$/g, ''));
            else if (!t) flush();
        }
        flush();
        sections.push({ kind: 'kv', title: 'Meta', rows });
    }
    const params: string[][] = [];
    const scripts: string[] = [];
    let section = '';
    let inScript = false;
    let script: string[] = [];
    for (const line of text.replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/)) {
        if (inScript) {
            if (line.includes('?>')) { inScript = false; scripts.push(script.join('\n')); script = []; } else script.push(line);
            continue;
        }
        if (line.trimStart().startsWith('<?')) { inScript = true; continue; }
        const m = /^(#?)([^=\s][^=]*)=(.*)$/.exec(line);
        if (!m) continue;
        if (m[1]) { if (m[2] === 'cm') section = m[3].trim(); else if (params.length < MAX_PARAMS) params.push(['', `#${m[2]}`, m[3].trim()]); continue; }
        if (params.length < MAX_PARAMS) params.push([section, m[2].trim(), m[3].trim()]);
    }
    if (params.length) sections.push({ kind: 'table', title: 'Parameters', columns: ['Section', 'Name', 'Value'], rows: params });
    if (scripts.length) sections.push({ kind: 'text', title: 'Script', text: scripts.join('\n\n').slice(0, 60_000) });
    if (sections.length === 0) throw new ProjectFormatError('Not a u-he preset.');
    return { format: 'u-he preset', sections, notes: [] };
}

export function parsePreset(bytes: Uint8Array, filename: string): AudioProjectInfo {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    switch (ext) {
        case 'fxp':
        case 'fxb': return parseFxp(bytes);
        case 'vstpreset': return parseVstPreset(bytes);
        case 'aupreset': return parseAuPreset(bytes);
        case 'vital': return parseVital(bytes);
        case 'h2p': return parseH2p(bytes);
        default: throw new ProjectFormatError(`Unsupported preset: .${ext}`);
    }
}
