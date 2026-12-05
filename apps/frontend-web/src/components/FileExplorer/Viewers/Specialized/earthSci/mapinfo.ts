import { type EarthDoc, MAX_ROWS, emptyDoc, latin1, utf8 } from './types';

// MapInfo's two text files that carry no geometry the map can draw: the .tab
// table definition (fields, coordinate system, the names of the files that hold
// the data) and the .mid attribute rows. A .mif with the geometry is read by
// the map (earthSci/mif.ts).

export const looksLikeTab = (head: Uint8Array): boolean => /^\s*!table\b/i.test(latin1(head.subarray(0, 64))) || /\bDefinition\s+Table\b/i.test(latin1(head.subarray(0, 4096)));
/** `.mid` is also a Standard MIDI file (`MThd`); the attribute rows are plain text. */
export const looksLikeMid = (head: Uint8Array): boolean => !(head[0] === 0x4d && head[1] === 0x54 && head[2] === 0x68 && head[3] === 0x64) && !head.subarray(0, 4096).includes(0);

export function readTab(bytes: Uint8Array): EarthDoc {
    const text = /WindowsLatin1/i.test(latin1(bytes.subarray(0, 2048))) ? latin1(bytes) : utf8(bytes);
    const doc = emptyDoc('MapInfo TAB');
    const lines = text.split(/\r?\n/).map(l => l.trim());
    const fields: string[][] = [];
    let inFields = 0;
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        let m: RegExpMatchArray | null;
        if (inFields > 0 && l) {
            const mm = l.match(/^(\S+)\s+(.*?)\s*;?$/);
            if (mm) fields.push([mm[1], mm[2].replace(/\s*;$/, '')]);
            inFields--;
            continue;
        }
        if ((m = l.match(/^!version\s+(\S+)/i))) doc.facts.push({ label: 'version', value: m[1] });
        else if ((m = l.match(/^!charset\s+(\S+)/i))) doc.facts.push({ label: 'charset', value: m[1] });
        else if ((m = l.match(/^Type\s+(\S+)/i))) doc.facts.push({ label: 'tableType', value: m[1] });
        else if ((m = l.match(/^File\s+"?([^"]+)"?/i))) doc.facts.push({ label: 'dataFile', value: m[1] });
        else if ((m = l.match(/^Fields\s+(\d+)/i))) inFields = Math.min(Number(m[1]), 1000);
        else if ((m = l.match(/^CoordSys\s+(.*)/i))) doc.facts.push({ label: 'crs', value: m[1].slice(0, 200) });
        else if ((m = l.match(/^Index\s+(.*)/i))) doc.facts.push({ label: 'index', value: m[1] });
    }
    if (fields.length) doc.tables.push({ title: 'fields', headers: ['name', 'type'], rows: fields, total: fields.length });
    doc.notes.push('tabNoGeometry');
    doc.raw = text.slice(0, 400000);
    return doc;
}

export function readMid(bytes: Uint8Array): EarthDoc {
    const text = utf8(bytes);
    const doc = emptyDoc('MapInfo MID');
    const lines = text.split(/\r?\n/).filter(l => l.length > 0);
    const delimiter = lines[0]?.includes('\t') ? '\t' : ',';
    const split = (line: string): string[] => {
        const out: string[] = [];
        let cur = ''; let q = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
            else if (ch === '"') q = true;
            else if (ch === delimiter) { out.push(cur); cur = ''; }
            else cur += ch;
        }
        out.push(cur);
        return out;
    };
    const rows = lines.slice(0, MAX_ROWS).map(split);
    const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
    doc.facts.push({ label: 'rows', value: String(lines.length) });
    doc.facts.push({ label: 'columns', value: String(width) });
    doc.facts.push({ label: 'delimiter', value: delimiter === '\t' ? 'tab' : delimiter });
    doc.tables.push({ title: 'attributes', headers: Array.from({ length: width }, (_, i) => String(i + 1)), rows: rows.map(r => Array.from({ length: width }, (_, i) => r[i] ?? '')), total: lines.length });
    doc.notes.push('midNoHeader');
    doc.raw = text.slice(0, 400000);
    return doc;
}
