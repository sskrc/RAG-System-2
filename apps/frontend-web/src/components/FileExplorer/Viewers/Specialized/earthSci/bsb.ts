import { type EarthDoc, emptyDoc, latin1 } from './types';

// BSB/KAP raster charts: the text header (chart name, scale, datum, projection,
// reference points, border polygon) and the run-length coded raster, drawn
// through the chart's palette.

export const looksLikeBsb = (head: Uint8Array): boolean => /^(!|BSB\/)/.test(latin1(head.subarray(0, 8))) && /BSB\/|NOS\/|KNP\//.test(latin1(head.subarray(0, 4096)));

const MAX_PIXELS = 60_000_000;

export function readBsb(bytes: Uint8Array): EarthDoc {
    const doc = emptyDoc('BSB / KAP');
    // the header ends at 0x1A 0x00; the byte after is the colour depth
    let end = -1;
    for (let i = 0; i + 1 < bytes.length && i < 1_000_000; i++) if (bytes[i] === 0x1a && bytes[i + 1] === 0x00) { end = i; break; }
    if (end < 0) throw new Error('BSB: no raster section');
    const header = latin1(bytes.subarray(0, end));
    // a line that starts with four spaces continues the one before
    const lines = header.split(/\r?\n/).reduce<string[]>((acc, l) => { if (/^ {4}/.test(l) && acc.length) acc[acc.length - 1] += l.trim(); else acc.push(l); return acc; }, []).filter(l => l && !l.startsWith('!'));
    const palette: number[][] = [];
    let width = 0; let height = 0;
    const refs: string[][] = [];
    const border: string[] = [];
    const get = (src: string, key: string) => src.match(new RegExp(`${key}=("[^"]*"|(?:(?!,|[A-Z]{2}=).)*)`))?.[1]?.replace(/"/g, '');
    for (const l of lines) {
        const sep = l.indexOf('/');
        const tag = l.slice(0, sep);
        const body = l.slice(sep + 1);
        if (tag === 'BSB') {
            doc.facts.push({ label: 'chartName', value: get(body, 'NA') ?? '' });
            const ra = body.match(/RA=(\d+),(\d+)/);
            if (ra) { width = Number(ra[1]); height = Number(ra[2]); }
            if (get(body, 'NU')) doc.facts.push({ label: 'chartNumber', value: get(body, 'NU') ?? '' });
            if (get(body, 'DU')) doc.facts.push({ label: 'resolution', value: `${get(body, 'DU')} dpi` });
        } else if (tag === 'NOS') {
            const ra = body.match(/RA=(\d+),(\d+)/);
            if (ra) { width = Number(ra[1]); height = Number(ra[2]); }
        } else if (tag === 'KNP') {
            for (const [label, key] of [['scale', 'SC'], ['datum', 'GD'], ['projection', 'PR'], ['units', 'UN'], ['soundingDatum', 'SD'], ['skewAngle', 'SK'], ['projectionParameter', 'PP']] as const) {
                const v = get(body, key);
                if (v) doc.facts.push({ label, value: v });
            }
        } else if (tag === 'RGB') {
            const v = body.split(',').map(Number);
            palette[v[0]] = [v[1], v[2], v[3]];
        } else if (tag === 'REF') refs.push(body.split(','));
        else if (tag === 'PLY') border.push(body.split(',').slice(1).join(', '));
        else if (tag === 'CED') { const s = get(body, 'ED'); if (s) doc.facts.push({ label: 'edition', value: s }); }
        else if (tag === 'VER') doc.facts.push({ label: 'version', value: body });
    }
    const pixels = width * height;
    if (width <= 0 || height <= 0 || pixels > MAX_PIXELS) throw new Error('BSB: size');
    let p = end + 2;
    const depth = bytes[p++];
    if (depth < 1 || depth > 7) throw new Error('BSB: colour depth');
    const rgba = new Uint8ClampedArray(width * height * 4);
    const shift = 7 - depth;
    const countMask = (1 << shift) - 1;
    const rowOf = (): number => { let v = 0; for (let k = 0; k < 4 && p < bytes.length; k++) { const b = bytes[p++]; v = (v << 7) | (b & 0x7f); if (!(b & 0x80)) break; } return v; };
    let rowsDone = 0;
    // after the last scan line comes the table of line offsets: stop there
    while (p < bytes.length && rowsDone < height) {
        const row = rowOf() - 1;
        if (row < 0 || row >= height) break;
        let x = 0;
        while (p < bytes.length && x <= width) {
            let b = bytes[p++];
            if (b === 0) break;
            const color = (b & 0x7f) >> shift;
            let count = b & countMask;
            while (b & 0x80 && p < bytes.length) { b = bytes[p++]; count = (count << 7) | (b & 0x7f); if (!(b & 0x80)) break; }
            count += 1;
            const c = palette[color] ?? [0, 0, 0];
            for (let k = 0; k < count && x < width; k++, x++) {
                const o = (row * width + x) * 4;
                rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = 255;
            }
        }
        rowsDone++;
    }
    doc.facts.push({ label: 'size', value: `${width} x ${height}` });
    doc.facts.push({ label: 'colours', value: String(palette.filter(Boolean).length) });
    if (rowsDone < height) doc.notes.push('partial');
    doc.image = { width, height, rgba };
    if (refs.length) doc.tables.push({ title: 'referencePoints', headers: ['no', 'x', 'y', 'lat', 'lon'], rows: refs.slice(0, 200), total: refs.length });
    if (border.length) doc.tables.push({ title: 'border', headers: ['latLon'], rows: border.slice(0, 200).map(b => [b]), total: border.length });
    doc.raw = header.slice(0, 200000);
    return doc;
}
