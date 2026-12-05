import { strFromU8, unzlibSync } from 'fflate';
import { decodeQoi } from '../../Image/retro/qoi';
import type { InfoGroup, Note, Picture, SliceModel } from './types';

// Prusa binary G-code (.bgcode): a header, then blocks - file / printer / print / slicer
// metadata (INI text), thumbnails (PNG, JPEG or QOI) and the G-code itself (heatshrink
// compressed, which is not decoded: the toolpath is not drawn).

export const isBgcode = (b: Uint8Array): boolean => b.length >= 10 && b[0] === 0x47 && b[1] === 0x43 && b[2] === 0x44 && b[3] === 0x45;

const BLOCK_TITLES = ['file', 'gcode', 'slicer', 'printer', 'print', 'thumbnail'];
const COMPRESSION = ['none', 'deflate', 'heatshrink 11,4', 'heatshrink 12,4'];
const MAX_ROWS = 120;

export const parseBgcode = (b: Uint8Array): SliceModel => {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const version = dv.getUint32(4, true);
    const checksum = dv.getUint16(8, true) === 1 ? 4 : 0;
    const groups: InfoGroup[] = [];
    const previews: { name: string; picture: Picture }[] = [];
    const notes: Note[] = [];
    let gcodeBytes = 0, gcodeBlocks = 0, undecoded = 0;
    let gcodeCompression = '';
    let p = 10;
    let guard = 0;
    while (p + 8 <= b.length && guard++ < 100000) {
        const type = dv.getUint16(p, true), compression = dv.getUint16(p + 2, true), size = dv.getUint32(p + 4, true);
        let q = p + 8;
        let stored = size;
        if (compression !== 0) {
            if (q + 4 > b.length) break;
            stored = dv.getUint32(q, true);
            q += 4;
        }
        const paramBytes = type === 5 ? 6 : 2;
        const data = q + paramBytes;
        if (data + stored > b.length) { notes.push({ key: 'cutShort' }); break; }
        if (type === 5) {
            const format = dv.getUint16(q, true), width = dv.getUint16(q + 2, true), height = dv.getUint16(q + 4, true);
            const bytes = b.subarray(data, data + stored);
            if (format === 0 || format === 1) {
                previews.push({ name: `${width}×${height}`, picture: { kind: 'encoded', bytes, mime: format === 0 ? 'image/png' : 'image/jpeg' } });
            } else if (format === 2) {
                try {
                    const d = decodeQoi(bytes);
                    previews.push({ name: `${width}×${height}`, picture: { kind: 'raster', width: d.width, height: d.height, rgba: new Uint8ClampedArray(d.rgba) } });
                } catch {
                    undecoded++;
                }
            } else undecoded++;
        } else if (type === 1) {
            gcodeBlocks++;
            gcodeBytes += size;
            gcodeCompression = COMPRESSION[compression] ?? String(compression);
        } else if (type === 0 || type === 2 || type === 3 || type === 4) {
            try {
                const raw = compression === 0 ? b.subarray(data, data + stored) : compression === 1 ? unzlibSync(b.subarray(data, data + stored)) : null;
                if (raw) {
                    const rows = strFromU8(raw).split(/\r?\n/).flatMap((line): [string, string][] => {
                        const eq = line.indexOf('=');
                        return eq > 0 ? [[line.slice(0, eq).trim(), line.slice(eq + 1).trim()]] : [];
                    });
                    groups.push({ title: BLOCK_TITLES[type], rows: rows.slice(0, MAX_ROWS) });
                    if (rows.length > MAX_ROWS) notes.push({ key: 'rowsCut', params: { title: BLOCK_TITLES[type], count: MAX_ROWS } });
                }
            } catch {
                notes.push({ key: 'metaUnreadable', params: { title: BLOCK_TITLES[type] } });
            }
        }
        p = data + stored + checksum;
    }
    if (gcodeBlocks) groups.push({ title: 'gcode', rows: [['blocks', String(gcodeBlocks)], ['size', `${gcodeBytes} B`], ['compression', gcodeCompression]] });
    notes.push({ key: 'gcodeNotDrawn' });
    if (undecoded) notes.push({ key: 'thumbnailsSkipped', params: { count: undecoded } });
    return { format: `BGCODE v${version}`, groups, layerCount: 0, layer: null, previews, notes };
};
