import { Gdi, colorRef, decodeBytes, type Point } from './gdi';
import { STOCK_BRUSH_COLORS } from './palette';

// Windows Metafile (WMF): an optional placeable header, then the records.

export interface WmfFile {
    placeable: boolean;
    /** The picture's frame in logical units: [x, y, width, height]. */
    frame: [number, number, number, number];
    unitsPerInch: number;
    version: number;
    recordCount: number;
    records: { fn: number; off: number }[];
    dv: DataView;
    bytes: Uint8Array;
}

const MAX_RECORDS = 1_000_000;

export const isWmf = (b: Uint8Array): boolean =>
    b.length >= 18 && ((b[0] === 0xd7 && b[1] === 0xcd && b[2] === 0xc6 && b[3] === 0x9a)
        || ((b[0] === 1 || b[0] === 2) && b[1] === 0 && b[2] === 9 && b[3] === 0));

export const parseWmf = (bytes: Uint8Array): WmfFile => {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let off = 0;
    let placeable = false;
    let frame: [number, number, number, number] = [0, 0, 0, 0];
    let unitsPerInch = 0;
    if (dv.getUint32(0, true) === 0x9ac6cdd7) {
        placeable = true;
        const l = dv.getInt16(6, true), t = dv.getInt16(8, true), r = dv.getInt16(10, true), b = dv.getInt16(12, true);
        frame = [Math.min(l, r), Math.min(t, b), Math.abs(r - l), Math.abs(b - t)];
        unitsPerInch = dv.getUint16(14, true);
        off = 22;
    }
    if (off + 18 > bytes.length) throw new Error('WMF header is cut short');
    const version = dv.getUint16(off + 4, true);
    off += dv.getUint16(off + 2, true) * 2;
    const records: { fn: number; off: number }[] = [];
    while (off + 6 <= bytes.length && records.length < MAX_RECORDS) {
        const words = dv.getUint32(off, true);
        const fn = dv.getUint16(off + 4, true);
        if (words < 3) break;
        records.push({ fn, off });
        if (fn === 0) break;
        off += words * 2;
    }
    if (!placeable) {
        // No frame in the file: the window the records set is the picture.
        let org: Point = [0, 0], ext: Point = [0, 0];
        for (const r of records) {
            const p = r.off + 6;
            if (r.fn === 0x020b && p + 4 <= bytes.length) org = [dv.getInt16(p + 2, true), dv.getInt16(p, true)];
            if (r.fn === 0x020c && p + 4 <= bytes.length) ext = [dv.getInt16(p + 2, true), dv.getInt16(p, true)];
        }
        frame = [Math.min(org[0], org[0] + ext[0]), Math.min(org[1], org[1] + ext[1]), Math.abs(ext[0]) || 800, Math.abs(ext[1]) || 600];
    }
    return { placeable, frame, unitsPerInch, version, recordCount: records.length, records, dv, bytes };
};

const NAMES: Record<number, string> = {
    0x0626: 'ESCAPE', 0x012c: 'SelectClipRegion', 0x0415: 'ExcludeClipRect', 0x0410: 'ScaleWindowExt', 0x0412: 'ScaleViewportExt',
    0x0b23: 'StretchBlt', 0x0922: 'BitBlt', 0x0325: 'Polyline', 0x0436: 'AnimatePalette', 0x0231: 'SetMapperFlags',
    0x0105: 'SetRelAbs', 0x0107: 'SetStretchBltMode', 0x0d33: 'SetDIBToDev', 0x0228: 'FillRegion', 0x0419: 'FloodFill',
    0x0548: 'ExtFloodFill', 0x0429: 'FrameRegion', 0x012a: 'InvertRegion', 0x012b: 'PaintRegion', 0x0214: 'MoveTo',
};

export const playWmf = (f: WmfFile, gdi: Gdi) => {
    const { dv, bytes } = f;
    // The window maps onto the frame until the file says otherwise (SetMapMode, SetWindowExt, ...).
    gdi.setMapMode(8);
    gdi.setWindowOrg(f.frame[0], f.frame[1]);
    gdi.setWindowExt(f.frame[2], f.frame[3]);
    gdi.setViewportOrg(f.frame[0], f.frame[1]);
    gdi.setViewportExt(f.frame[2], f.frame[3]);
    for (const r of f.records) {
        const p = r.off + 6;
        const end = r.off + dv.getUint32(r.off, true) * 2;
        const need = (n: number) => p + n <= Math.min(end, bytes.length);
        const i16 = (o: number) => dv.getInt16(p + o, true);
        const u16 = (o: number) => dv.getUint16(p + o, true);
        const u32 = (o: number) => dv.getUint32(p + o, true);
        const points = (o: number, n: number): Point[] => {
            const out: Point[] = [];
            for (let i = 0; i < n && need(o + i * 4 + 4); i++) out.push([i16(o + i * 4), i16(o + i * 4 + 2)]);
            return out;
        };
        try {
            switch (r.fn) {
                case 0x0000: case 0x0035: case 0x0234: case 0x0104: case 0x0105: case 0x0107: case 0x0231: case 0x0626: case 0x0436: break;
                case 0x0103: gdi.setMapMode(u16(0)); break;
                case 0x0102: gdi.setBkMode(u16(0)); break;
                case 0x0106: gdi.setPolyFill(u16(0)); break;
                case 0x012e: gdi.setTextAlign(u16(0)); break;
                case 0x0209: gdi.setTextColor(colorRef(u32(0))); break;
                case 0x0201: gdi.setBkColor(colorRef(u32(0))); break;
                case 0x020b: gdi.setWindowOrg(i16(2), i16(0)); break;
                case 0x020c: gdi.setWindowExt(i16(2), i16(0)); break;
                case 0x020d: gdi.setViewportOrg(i16(2), i16(0)); break;
                case 0x020e: gdi.setViewportExt(i16(2), i16(0)); break;
                case 0x020f: gdi.offsetWindowOrg(i16(2), i16(0)); break;
                case 0x0211: gdi.offsetViewportOrg(i16(2), i16(0)); break;
                case 0x001e: gdi.save(); break;
                case 0x0127: gdi.restore(i16(0)); break;
                case 0x0214: gdi.moveTo(i16(2), i16(0)); break;
                case 0x0213: gdi.lineTo(i16(2), i16(0)); break;
                case 0x0325: gdi.polyline(points(2, u16(0))); break;
                case 0x0324: gdi.polygon(points(2, u16(0))); break;
                case 0x0538: {
                    const n = u16(0);
                    const counts = Array.from({ length: n }, (_, i) => u16(2 + i * 2));
                    const all = points(2 + n * 2, counts.reduce((a, b) => a + b, 0));
                    let at = 0;
                    gdi.polyPolygon(counts.map((c) => { const part = all.slice(at, at + c); at += c; return part; }));
                    break;
                }
                case 0x041b: gdi.rect(i16(6), i16(4), i16(2), i16(0)); break;
                case 0x0418: gdi.ellipse(i16(6), i16(4), i16(2), i16(0)); break;
                case 0x061c: gdi.roundRect(i16(10), i16(8), i16(6), i16(4), i16(2), i16(0)); break;
                case 0x0817: case 0x081a: case 0x0830:
                    gdi.arc(r.fn === 0x0817 ? 'arc' : r.fn === 0x081a ? 'pie' : 'chord', i16(14), i16(12), i16(10), i16(8), [i16(6), i16(4)], [i16(2), i16(0)]);
                    break;
                case 0x0521: {
                    const len = u16(0);
                    const pad = len + (len & 1);
                    const s = decodeBytes(bytes.subarray(p + 2, p + 2 + len), gdi.charset);
                    gdi.text(i16(4 + pad), i16(2 + pad), s);
                    break;
                }
                case 0x0a32: {
                    const len = u16(4), opts = u16(6);
                    const hasRect = (opts & 6) !== 0;
                    const at = 8 + (hasRect ? 8 : 0);
                    const s = decodeBytes(bytes.subarray(p + at, p + at + len), gdi.charset);
                    gdi.text(i16(2), i16(0), s, hasRect ? { rect: [i16(8), i16(10), i16(12), i16(14)], opaque: (opts & 2) !== 0 } : undefined);
                    break;
                }
                case 0x02fc: gdi.addObject({ kind: 'brush', style: u16(0), color: colorRef(u32(2)), hatch: u16(6) }); break;
                case 0x01f9: case 0x0142: gdi.addObject({ kind: 'brush', style: 3, color: STOCK_BRUSH_COLORS[2], hatch: 0 }); break;
                case 0x02fa: {
                    const style = u16(0);
                    const width = i16(2);
                    gdi.addObject({ kind: 'pen', style, width, color: colorRef(u32(6)), cap: 'round', join: 'round' });
                    break;
                }
                case 0x02fb: {
                    let e = p + 18;
                    while (e < end && e < bytes.length && bytes[e] !== 0) e++;
                    const charset = bytes[p + 13];
                    gdi.addObject({
                        kind: 'font', height: i16(0), escapement: i16(4), weight: i16(8), italic: bytes[p + 10] !== 0,
                        underline: bytes[p + 11] !== 0, strike: bytes[p + 12] !== 0, charset,
                        face: decodeBytes(bytes.subarray(p + 18, e), charset),
                    });
                    break;
                }
                case 0x00f7: case 0x06ff: case 0x02fd: case 0x06fe: gdi.addObject({ kind: 'other' }); break;
                case 0x012d: gdi.selectObject(u16(0)); break;
                case 0x01f0: gdi.deleteObject(u16(0)); break;
                case 0x0416: gdi.clipRect(i16(6), i16(4), i16(2), i16(0)); break;
                case 0x061d: if (!gdi.patBlt(i16(10), i16(8), i16(6), i16(4), u32(0))) gdi.skip('PatBlt (raster op)'); break;
                case 0x041f: gdi.setPixel(i16(6), i16(4), colorRef(u32(0))); break;
                case 0x0f43: // StretchDIB
                    if (!gdi.dib(bytes, p + 22, undefined, [i16(12), i16(10), i16(8), i16(6)], i16(20), i16(18), i16(16), i16(14))) gdi.skip('StretchDIB (compressed bitmap)');
                    break;
                case 0x0b41: // DibStretchBlt
                    if (end - r.off <= 30) { if (!gdi.patBlt(i16(18), i16(16), i16(14), i16(12), u32(0))) gdi.skip('DibStretchBlt (raster op)'); break; }
                    if (!gdi.dib(bytes, p + 20, undefined, [i16(10), i16(8), i16(6), i16(4)], i16(18), i16(16), i16(14), i16(12))) gdi.skip('DibStretchBlt (compressed bitmap)');
                    break;
                case 0x0940: // DibBitBlt
                    if (end - r.off <= 26) { if (!gdi.patBlt(i16(14), i16(12), i16(10), i16(8), u32(0))) gdi.skip('DibBitBlt (raster op)'); break; }
                    if (!gdi.dib(bytes, p + 16, undefined, [i16(6), i16(4), i16(10), i16(8)], i16(14), i16(12), i16(10), i16(8))) gdi.skip('DibBitBlt (compressed bitmap)');
                    break;
                default:
                    gdi.skip(NAMES[r.fn] ?? `0x${r.fn.toString(16).padStart(4, '0')}`);
            }
        } catch {
            gdi.skip('(unreadable record)');
        }
    }
};
