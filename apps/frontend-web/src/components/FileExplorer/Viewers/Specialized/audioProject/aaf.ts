// AAF (.aaf) and OMF (.omf): the interchange files of Avid, Pro Tools and
// other editors. An AAF is a compound file (OLE) whose storages are objects:
// Header, Content, the mobs (composition, master and source), their slots and
// the essence. The reader (cfb/cfbReader.ts) gives the tree; each object's
// `properties` stream is a list of (property id, format, length) and the
// values, from which the mob's name (property 0x4402) and the header's version
// are read. The ids are the ones every AAF file uses for the standard classes;
// a file's own extensions are not looked up.
//
// OMF (version 1) is a Bento container: it is named by its 8-byte mark and the
// "OMFI:" property names its table of contents holds; nothing deeper is read.

import { isCfb, parseCfb, CfbError, type CfbEntry, type CfbFile } from '../cfb/cfbReader';
import { cap, fileSizeLabel, ProjectFormatError, type AudioProjectInfo, type Section } from './model';

const MAX_STREAM = 1024 * 1024;
const MAX_MOBS = 5000;

const MOB_CLASSES: Record<string, string> = { '35': 'Composition mob', '36': 'Master mob', '37': 'Source mob' };

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];

/** The values of an object's `properties` stream by property id (the byte order mark `L` or `B` first). */
function readProperties(b: Uint8Array): Map<number, Uint8Array> {
    const out = new Map<number, Uint8Array>();
    if (b.length < 4 || (b[0] !== 0x4c && b[0] !== 0x42)) return out;
    const rd = b[0] === 0x4c ? u16 : u16be;
    const count = rd(b, 2);
    let at = 4 + count * 6;
    if (at > b.length) return out;
    for (let i = 0; i < count; i++) {
        const pid = rd(b, 4 + i * 6);
        const size = rd(b, 4 + i * 6 + 4);
        out.set(pid, b.subarray(at, Math.min(b.length, at + size)));
        at += size;
    }
    return out;
}

const utf16 = (b: Uint8Array | undefined, big: boolean): string => {
    if (!b || b.length < 2) return '';
    const text = new TextDecoder(big ? 'utf-16be' : 'utf-16le').decode(b.subarray(0, b.length & ~1));
    const z = text.indexOf('\0');
    return z < 0 ? text : text.slice(0, z);
};

export function parseAaf(bytes: Uint8Array): AudioProjectInfo {
    if (!isCfb(bytes)) throw new ProjectFormatError('Not an AAF file (no compound file header).');
    let file: CfbFile;
    try { file = parseCfb(bytes); } catch (e) {
        if (e instanceof CfbError) throw new ProjectFormatError(e.message);
        throw e;
    }
    const readStream = (e: CfbEntry): Uint8Array => {
        try { return file.read(e, MAX_STREAM); } catch { return new Uint8Array(0); }
    };
    const notes: string[] = [];
    const sections: Section[] = [];
    const root = file.entries.find((e) => e.kind === 'root');
    const isAaf = root?.clsid.startsWith('a598b3b3901cd411') ?? false;
    if (!isAaf) notes.push('The root object is not the AAF root class; this may be another compound file.');

    const rootProps = file.find('properties');
    const big = rootProps ? readStream(rootProps)[0] === 0x42 : false;
    const info: [string, string][] = [['Entries', String(file.entries.length)], ['File size', fileSizeLabel(bytes.length)]];
    const header = file.find('Header-2/properties');
    if (header) {
        const props = readProperties(readStream(header));
        const v = props.get(0x3b05);
        if (v && v.length >= 2) info.push(['AAF version', `${v[0]}.${v[1]}`]);
        const op = props.get(0x3b09);
        if (op) info.push(['Operational pattern', `${op.length} bytes`]);
    }

    const mobs: string[][] = [];
    let essenceBytes = 0;
    let essenceCount = 0;
    for (const e of file.entries) {
        if (/\/Mobs-[0-9a-f]+\{[0-9a-f]+\}$/.test(e.path) && e.kind === 'storage' && mobs.length < MAX_MOBS) {
            const props = file.find(`${e.path}/properties`);
            const name = props ? utf16(readProperties(readStream(props)).get(0x4402), big) : '';
            const slots = file.entries.filter((c) => c.kind === 'storage' && c.path.startsWith(`${e.path}/Slots-`) && !c.path.slice(e.path.length + 1).includes('/')).length;
            const cls = MOB_CLASSES[e.clsid.slice(14, 16)] ?? 'Mob';
            mobs.push([cls, name, String(slots), e.path.slice(e.path.lastIndexOf('/') + 1)]);
        } else if (/EssenceData/i.test(e.path)) {
            if (e.kind === 'stream') { essenceBytes += e.size; essenceCount++; }
        }
    }
    info.push(['Mobs', String(mobs.length)]);
    if (essenceCount) info.push(['Embedded essence', `${essenceCount} streams, ${fileSizeLabel(essenceBytes)}`]);
    sections.push({ kind: 'kv', title: 'AAF', rows: info });
    if (mobs.length) sections.push({ kind: 'table', title: 'Mobs', columns: ['Kind', 'Name', 'Slots', 'Storage'], rows: cap(mobs) });

    // the object tree, without the meta dictionary (hundreds of definitions every file repeats)
    let dictionary = 0;
    const tree: string[][] = [];
    for (const e of file.entries) {
        if (e.path.startsWith('MetaDictionary')) { dictionary++; continue; }
        if (e.kind === 'root' || e.path.endsWith('/properties')) continue;
        const depth = e.path.split('/').length - 1;
        tree.push([`${'  '.repeat(depth)}${e.path.slice(e.path.lastIndexOf('/') + 1)}`, e.kind, e.kind === 'stream' ? String(e.size) : '']);
    }
    if (dictionary) notes.push(`The meta dictionary (${dictionary} entries) is left out of the object tree.`);
    sections.push({ kind: 'table', title: 'Objects', columns: ['Name', 'Kind', 'Size'], rows: cap(tree) });
    notes.push('Clips and their positions on the slots are not decoded.');
    return { format: 'AAF', sections, notes };
}

// ---- OMF (version 1, Bento)

const BENTO = [0xa4, 0x43, 0x4d, 0xa5, 0x0d, 0x0a, 0x1a, 0x0a];

/** The Bento container mark OMF Interchange files start with. */
export function looksLikeOmf(head: Uint8Array): boolean {
    return head.length >= 8 && BENTO.every((b, i) => head[i] === b);
}

export function parseOmf(bytes: Uint8Array): AudioProjectInfo {
    if (!looksLikeOmf(bytes)) throw new ProjectFormatError('Not an OMF file (no Bento container mark).');
    const counts = new Map<string, number>();
    const text = new TextDecoder('latin1').decode(bytes);
    for (const m of text.matchAll(/OMFI:[A-Za-z0-9_:]{2,64}/g)) {
        if (counts.size >= 2000 && !counts.has(m[0])) continue;
        counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
    }
    const sections: Section[] = [{ kind: 'kv', title: 'OMF', rows: [['Container', 'Bento'], ['File size', fileSizeLabel(bytes.length)], ['OMFI property names', String(counts.size)]] }];
    if (counts.size) sections.push({ kind: 'table', title: 'OMFI properties', columns: ['Name', 'Count'], rows: cap([...counts].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, String(v)])) });
    return { format: 'OMF Interchange', sections, notes: ['Only the property names are listed: the compositions and media in the container are not decoded.'] };
}
