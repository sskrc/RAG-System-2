import { Gdi, colorRef, decodeBytes, type Matrix, type Point } from './gdi';
import { STOCK_BRUSH_COLORS } from './palette';

// Enhanced Metafile (EMF, EMF+ inside it as comments): a header record, then the records.

export interface EmfFile {
    /** The picture's rectangle in device units: [x, y, width, height]. */
    frame: [number, number, number, number];
    description: string;
    version: number;
    recordCount: number;
    records: { type: number; off: number; size: number }[];
    dv: DataView;
    bytes: Uint8Array;
    plusOnly: boolean;
}

const MAX_RECORDS = 2_000_000;

export const isEmf = (b: Uint8Array): boolean =>
    b.length >= 44 && b[0] === 1 && b[1] === 0 && b[2] === 0 && b[3] === 0 && b[40] === 0x20 && b[41] === 0x45 && b[42] === 0x4d && b[43] === 0x46;

export const parseEmf = (bytes: Uint8Array): EmfFile => {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (!isEmf(bytes)) throw new Error('not an EMF');
    const headerSize = dv.getUint32(4, true);
    const bounds = [dv.getInt32(8, true), dv.getInt32(12, true), dv.getInt32(16, true), dv.getInt32(20, true)];
    const frame01 = [dv.getInt32(24, true), dv.getInt32(28, true), dv.getInt32(32, true), dv.getInt32(36, true)];
    const nDesc = dv.getUint32(44 + 8, true), offDesc = dv.getUint32(44 + 12, true);
    let description = '';
    if (nDesc > 0 && nDesc < 1024 && offDesc + nDesc * 2 <= bytes.length) {
        description = new TextDecoder('utf-16le').decode(bytes.subarray(offDesc, offDesc + nDesc * 2)).replace(/\0+/g, ' ').trim();
    }
    let frame: [number, number, number, number];
    if (bounds[2] >= bounds[0] && bounds[3] >= bounds[1] && bounds[2] - bounds[0] + bounds[3] - bounds[1] > 0) {
        frame = [bounds[0], bounds[1], bounds[2] - bounds[0] + 1, bounds[3] - bounds[1] + 1];
    } else {
        // Empty bounds: the frame (0.01 mm) in device pixels.
        const devW = dv.getInt32(72, true), devH = dv.getInt32(76, true), mmW = dv.getInt32(80, true), mmH = dv.getInt32(84, true);
        const kx = mmW > 0 ? devW / (mmW * 100) : 0.0378, ky = mmH > 0 ? devH / (mmH * 100) : 0.0378;
        frame = [frame01[0] * kx, frame01[1] * ky, Math.max(1, (frame01[2] - frame01[0]) * kx), Math.max(1, (frame01[3] - frame01[1]) * ky)];
    }
    const records: EmfFile['records'] = [];
    let off = 0;
    let drawing = 0;
    let plus = 0;
    while (off + 8 <= bytes.length && records.length < MAX_RECORDS) {
        const type = dv.getUint32(off, true), size = dv.getUint32(off + 4, true);
        if (size < 8 || size % 4 !== 0 || off + size > bytes.length) break;
        records.push({ type, off, size });
        if (type === 70 && size >= 16 && dv.getUint32(off + 12, true) === 0x2b464d45) plus++;
        else if (type !== 1 && type !== 14 && type !== 70) drawing++;
        off += size;
        if (type === 14) break;
    }
    return {
        frame, description, version: dv.getUint32(44 + 4, true), recordCount: records.length, records, dv, bytes,
        plusOnly: plus > 0 && drawing === 0 && headerSize > 0,
    };
};

const PLUS_NAMES: Record<number, string> = {
    0x4001: 'Header', 0x4002: 'EndOfFile', 0x4003: 'Comment', 0x4004: 'GetDC', 0x4005: 'MultiFormatStart', 0x4006: 'MultiFormatSection',
    0x4007: 'MultiFormatEnd', 0x4008: 'Object', 0x4009: 'Clear', 0x400a: 'FillRects', 0x400b: 'DrawRects', 0x400c: 'FillPolygon',
    0x400d: 'DrawLines', 0x400e: 'FillEllipse', 0x400f: 'DrawEllipse', 0x4010: 'FillPie', 0x4011: 'DrawPie', 0x4012: 'DrawArc',
    0x4013: 'FillRegion', 0x4014: 'FillPath', 0x4015: 'DrawPath', 0x4016: 'FillClosedCurve', 0x4017: 'DrawClosedCurve', 0x4018: 'DrawCurve',
    0x4019: 'DrawBeziers', 0x401a: 'DrawImage', 0x401b: 'DrawImagePoints', 0x401c: 'DrawString', 0x401d: 'SetRenderingOrigin',
    0x401e: 'SetAntiAliasMode', 0x401f: 'SetTextRenderingHint', 0x4020: 'SetTextContrast', 0x4021: 'SetInterpolationMode',
    0x4022: 'SetPixelOffsetMode', 0x4023: 'SetCompositingMode', 0x4024: 'SetCompositingQuality', 0x4025: 'Save', 0x4026: 'Restore',
    0x4027: 'BeginContainer', 0x4028: 'BeginContainerNoParams', 0x4029: 'EndContainer', 0x402a: 'SetWorldTransform',
    0x402b: 'ResetWorldTransform', 0x402c: 'MultiplyWorldTransform', 0x402d: 'TranslateWorldTransform', 0x402e: 'ScaleWorldTransform',
    0x402f: 'RotateWorldTransform', 0x4030: 'SetPageTransform', 0x4031: 'ResetClip', 0x4032: 'SetClipRect', 0x4033: 'SetClipPath',
    0x4034: 'SetClipRegion', 0x4035: 'OffsetClip', 0x4036: 'DrawDriverString', 0x4037: 'StrokeFillPath', 0x4038: 'SerializableObject',
    0x4039: 'SetTSGraphics', 0x403a: 'SetTSClip',
};

const NAMES: Record<number, string> = {
    13: 'SetBrushOrgEx', 28: 'SetMetaRgn', 29: 'ExcludeClipRect', 31: 'ScaleViewportExtEx', 32: 'ScaleWindowExtEx', 41: 'AngleArc',
    53: 'ExtFloodFill', 56: 'PolyDraw', 65: 'FlattenPath', 66: 'WidenPath', 71: 'FillRgn', 72: 'FrameRgn', 73: 'InvertRgn', 74: 'PaintRgn',
    75: 'ExtSelectClipRgn', 78: 'MaskBlt', 79: 'PlgBlt', 92: 'PolyDraw16', 93: 'CreateMonoBrush', 96: 'PolyTextOutA', 97: 'PolyTextOutW',
    108: 'SmallTextOut', 114: 'AlphaBlend', 116: 'TransparentBlt', 118: 'GradientFill', 100: 'ColorMatchToTargetW',
};

export interface EmfPlayResult { plus: Map<string, number> }

export const playEmf = (f: EmfFile, gdi: Gdi): EmfPlayResult => {
    const { dv, bytes } = f;
    const plus = new Map<string, number>();
    for (const r of f.records) {
        const { off, size } = r;
        const end = off + size;
        const i32 = (o: number) => dv.getInt32(off + o, true);
        const u32 = (o: number) => dv.getUint32(off + o, true);
        const f32 = (o: number) => dv.getFloat32(off + o, true);
        const has = (n: number) => off + n <= end;
        const pts = (o: number, n: number, wide: boolean): Point[] => {
            const out: Point[] = [];
            const step = wide ? 4 : 8;
            for (let i = 0; i < n && has(o + (i + 1) * step); i++) {
                out.push(wide ? [dv.getInt16(off + o + i * 4, true), dv.getInt16(off + o + i * 4 + 2, true)] : [i32(o + i * 8), i32(o + i * 8 + 4)]);
            }
            return out;
        };
        const xform = (o: number): Matrix => [f32(o), f32(o + 4), f32(o + 8), f32(o + 12), f32(o + 16), f32(o + 20)];
        const bitmapArgs = (offBmi: number, offBits: number, cbBmi: number): [number, number | undefined] | null =>
            cbBmi > 0 && off + u32(offBmi) + cbBmi <= end ? [off + u32(offBmi), off + u32(offBits)] : null;
        try {
            switch (r.type) {
                case 1: case 14: case 20: case 21: case 13: case 48: case 49: case 50: case 51: case 52: case 58: case 98: case 99: case 57:
                case 115: case 117: case 119: case 120: case 121: case 122: case 123: case 124: case 125: case 126: case 127: case 128:
                    break;
                case 2: gdi.polyBezier(pts(28, u32(24), false)); break;
                case 3: gdi.polygon(pts(28, u32(24), false)); break;
                case 4: gdi.polyline(pts(28, u32(24), false)); break;
                case 5: gdi.polyBezierTo(pts(28, u32(24), false)); break;
                case 6: gdi.polylineTo(pts(28, u32(24), false)); break;
                case 85: gdi.polyBezier(pts(28, u32(24), true)); break;
                case 86: gdi.polygon(pts(28, u32(24), true)); break;
                case 87: gdi.polyline(pts(28, u32(24), true)); break;
                case 88: gdi.polyBezierTo(pts(28, u32(24), true)); break;
                case 89: gdi.polylineTo(pts(28, u32(24), true)); break;
                case 7: case 8: case 90: case 91: {
                    const wide = r.type >= 90;
                    const n = u32(24);
                    if (n > 100000) break;
                    const counts = Array.from({ length: n }, (_, i) => u32(32 + i * 4));
                    const all = pts(32 + n * 4, counts.reduce((a, b) => a + b, 0), wide);
                    let at = 0;
                    gdi.polyPolygon(counts.map((c) => { const part = all.slice(at, at + c); at += c; return part; }), r.type === 8 || r.type === 91);
                    break;
                }
                case 9: gdi.setWindowExt(i32(8), i32(12)); break;
                case 10: gdi.setWindowOrg(i32(8), i32(12)); break;
                case 11: gdi.setViewportExt(i32(8), i32(12)); break;
                case 12: gdi.setViewportOrg(i32(8), i32(12)); break;
                case 15: gdi.setPixel(i32(8), i32(12), colorRef(u32(16))); break;
                case 17: gdi.setMapMode(u32(8)); break;
                case 18: gdi.setBkMode(u32(8)); break;
                case 19: gdi.setPolyFill(u32(8)); break;
                case 22: gdi.setTextAlign(u32(8)); break;
                case 24: gdi.setTextColor(colorRef(u32(8))); break;
                case 25: gdi.setBkColor(colorRef(u32(8))); break;
                case 27: gdi.moveTo(i32(8), i32(12)); break;
                case 30: gdi.clipRect(i32(8), i32(12), i32(16), i32(20)); break;
                case 33: gdi.save(); break;
                case 34: gdi.restore(i32(8)); break;
                case 35: gdi.setWorld(xform(8)); break;
                case 36: gdi.modifyWorld(xform(8), u32(32)); break;
                case 37: gdi.selectObject(u32(8)); break;
                case 40: gdi.deleteObject(u32(8)); break;
                case 38: gdi.setObject(u32(8), { kind: 'pen', style: u32(12), width: i32(16), color: colorRef(u32(24)), cap: 'round', join: 'round' }); break;
                case 95: { // ExtCreatePen: the LOGPENEX follows the four offsets and sizes
                    const style = u32(28);
                    const endcap = style & 0xf00, join = style & 0xf000;
                    gdi.setObject(u32(8), {
                        kind: 'pen', style: style & 15, width: u32(32), color: colorRef(u32(40)),
                        cap: endcap === 0x100 ? 'square' : endcap === 0x200 ? 'butt' : 'round',
                        join: join === 0x1000 ? 'bevel' : join === 0x2000 ? 'miter' : 'round',
                    });
                    break;
                }
                case 39: gdi.setObject(u32(8), { kind: 'brush', style: u32(12), color: colorRef(u32(16)), hatch: u32(20) }); break;
                case 93: case 94: gdi.setObject(u32(8), { kind: 'brush', style: 3, color: STOCK_BRUSH_COLORS[2], hatch: 0 }); break;
                case 82: {
                    const charset = bytes[off + 12 + 23];
                    const name = new TextDecoder('utf-16le').decode(bytes.subarray(off + 12 + 28, off + 12 + 28 + 64)).split('\0')[0];
                    gdi.setObject(u32(8), {
                        kind: 'font', height: i32(12), escapement: i32(20), weight: i32(28), italic: bytes[off + 12 + 20] !== 0,
                        underline: bytes[off + 12 + 21] !== 0, strike: bytes[off + 12 + 22] !== 0, charset, face: name,
                    });
                    break;
                }
                case 42: gdi.ellipse(i32(8), i32(12), i32(16), i32(20)); break;
                case 43: gdi.rect(i32(8), i32(12), i32(16), i32(20)); break;
                case 44: gdi.roundRect(i32(8), i32(12), i32(16), i32(20), i32(24), i32(28)); break;
                case 45: case 46: case 47:
                    gdi.arc(r.type === 45 ? 'arc' : r.type === 46 ? 'chord' : 'pie', i32(8), i32(12), i32(16), i32(20), [i32(24), i32(28)], [i32(32), i32(36)]);
                    break;
                case 54: gdi.lineTo(i32(8), i32(12)); break;
                case 59: gdi.beginPath(); break;
                case 60: gdi.endPath(); break;
                case 61: gdi.closeFigure(); break;
                case 62: gdi.paintPath('fill'); break;
                case 63: gdi.paintPath('both'); break;
                case 64: gdi.paintPath('stroke'); break;
                case 67: gdi.clipPath(); break;
                case 68: gdi.abortPath(); break;
                case 70: {
                    if (has(16) && u32(12) === 0x2b464d45) {
                        let p = off + 16;
                        const stop = Math.min(end, off + 12 + u32(8));
                        let guard = 0;
                        while (p + 12 <= stop && guard++ < 100000) {
                            const type = dv.getUint16(p, true), sz = dv.getUint32(p + 4, true);
                            const name = PLUS_NAMES[type] ?? `0x${type.toString(16)}`;
                            plus.set(name, (plus.get(name) ?? 0) + 1);
                            if (sz < 12) break;
                            p += sz;
                        }
                    }
                    break;
                }
                case 76: case 77: { // BitBlt, StretchBlt
                    const bm = bitmapArgs(84, 92, u32(88));
                    const dx = i32(24), dy = i32(28), dw = i32(32), dh = i32(36);
                    if (!bm) { if (!gdi.patBlt(dx, dy, dw, dh, u32(40))) gdi.skip(`${r.type === 76 ? 'BitBlt' : 'StretchBlt'} (raster op)`); break; }
                    const sw = r.type === 77 ? i32(100) : dw, sh = r.type === 77 ? i32(104) : dh;
                    if (!gdi.dib(bytes, bm[0], bm[1], [i32(44), i32(48), sw, sh], dx, dy, dw, dh)) gdi.skip('BitBlt (compressed bitmap)');
                    break;
                }
                case 80: { // SetDIBitsToDevice
                    const bm = bitmapArgs(48, 56, u32(52));
                    if (!bm || !gdi.dib(bytes, bm[0], bm[1], [i32(32), i32(36), i32(40), i32(44)], i32(24), i32(28), i32(40), i32(44))) gdi.skip('SetDIBitsToDevice');
                    break;
                }
                case 81: { // StretchDIBits
                    const bm = bitmapArgs(48, 56, u32(52));
                    if (!bm) { if (!gdi.patBlt(i32(24), i32(28), i32(72), i32(76), u32(68))) gdi.skip('StretchDIBits (raster op)'); break; }
                    if (!gdi.dib(bytes, bm[0], bm[1], [i32(32), i32(36), i32(40), i32(44)], i32(24), i32(28), i32(72), i32(76))) gdi.skip('StretchDIBits (compressed bitmap)');
                    break;
                }
                case 83: case 84: { // ExtTextOutA / ExtTextOutW
                    const n = u32(44), at = off + u32(48), opts = u32(52);
                    if (n > 65536 || at + n > end) break;
                    const text = r.type === 84
                        ? new TextDecoder('utf-16le').decode(bytes.subarray(at, Math.min(end, at + n * 2)))
                        : decodeBytes(bytes.subarray(at, at + n), gdi.charset);
                    const rc: [number, number, number, number] = [i32(56), i32(60), i32(64), i32(68)];
                    gdi.text(i32(36), i32(40), text, (opts & 2) !== 0 ? { rect: rc, opaque: true } : undefined);
                    break;
                }
                default:
                    gdi.skip(NAMES[r.type] ?? `EMR_${r.type}`);
            }
        } catch {
            gdi.skip('(unreadable record)');
        }
    }
    return { plus };
};
