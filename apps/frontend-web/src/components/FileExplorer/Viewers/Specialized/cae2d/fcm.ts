// Brother ScanNCut `.fcm` / `.vcm`: a header (names, a thumbnail), the mat size and a table of pieces, each
// with a transform and paths of lines and cubic Béziers in hundredths of a millimetre. Layout cross-checked
// against the open-source open-fcm reader's description of the format.

import { DrawingBuilder, type Drawing } from './drawModel';

const BEZIER_STEPS = 12;
const MAX_PIECES = 50_000;
/** Path tool flags (bit set) that are not a blade cut. */
const TOOL_OPEN = 0x0001;
const TOOL_DRAW = 0x0004;

class Reader {
    p = 0;
    readonly view: DataView;
    constructor(readonly bytes: Uint8Array) {
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    need(n: number) { if (n < 0 || this.p + n > this.bytes.length) throw new RangeError('end of data'); }
    u8() { this.need(1); return this.bytes[this.p++]; }
    u16() { this.need(2); const v = this.view.getUint16(this.p, true); this.p += 2; return v; }
    u32() { this.need(4); const v = this.view.getUint32(this.p, true); this.p += 4; return v; }
    i32() { this.need(4); const v = this.view.getInt32(this.p, true); this.p += 4; return v; }
    f32() { this.need(4); const v = this.view.getFloat32(this.p, true); this.p += 4; return v; }
    skip(n: number) { this.need(n); this.p += n; }
    ascii(n: number) { this.need(n); const s = String.fromCharCode(...this.bytes.subarray(this.p, this.p + n)); this.p += n; return s; }
    /** A one-byte count of UTF-16 code units, then the units. */
    wide(): string {
        const n = this.u8();
        let s = '';
        for (let i = 0; i < n; i++) s += String.fromCharCode(this.u16());
        return s;
    }
    sub(n: number): Reader { this.need(n); const r = new Reader(this.bytes.subarray(this.p, this.p + n)); this.p += n; return r; }
}

export function parseFcm(bytes: Uint8Array): Drawing {
    const r = new Reader(bytes);
    const tag = bytes.length >= 4 ? String.fromCharCode(...bytes.subarray(0, 4)) : '';
    if (tag !== '#FCM' && tag !== '#VCM') throw new Error('NOT_FCM');
    r.p = 4;
    const version = r.ascii(4);
    r.u32();
    const headerLength = r.u32();
    const header = r.sub(headerLength);
    header.skip(8);
    const longName = header.wide();
    const author = header.wide();
    const copyright = header.wide();

    const fileType = r.u32();
    r.u32();
    const width = r.u32();
    const height = r.u32();
    r.u32();
    if (fileType === 0x38) {
        r.u32();
        const marks = r.u32();
        r.skip(Math.min(marks, 64) * 8);
    }

    const offsetCount = r.u32();
    if (offsetCount > MAX_PIECES) throw new Error('TOO_MANY');
    const offsets: number[] = [];
    for (let i = 0; i < offsetCount; i++) offsets.push(r.u32());
    const totalLength = r.u32();
    const idCount = r.u32();
    r.skip(idCount * 2);
    r.need(totalLength);
    const pieceData = r.bytes.subarray(r.p, r.p + totalLength);

    const b = new DrawingBuilder();
    const cut = b.layer('cut');
    const draw = b.layer('draw');
    b.layer('mat');
    b.poly(2, [0, 0, width, 0, width, height, 0, height], { closed: true });

    let paths = 0;
    for (const offset of offsets) {
        const pr = new Reader(pieceData.subarray(Math.min(offset, pieceData.length)));
        pr.skip(8);
        pr.u32(); pr.u32();
        let m: number[] = [1, 0, 0, 1, 0, 0];
        if (pr.u32() !== 0) m = [pr.f32(), pr.f32(), pr.f32(), pr.f32(), pr.f32(), pr.f32()];
        pr.u32(); pr.u32(); pr.u32();
        pr.skip(pr.u32());
        const pathCount = pr.u32();
        for (let i = 0; i < pathCount; i++) {
            const pathReader = pr.sub(pr.u32());
            pathReader.u32();
            const tool = pathReader.u32();
            const outlineCount = pathReader.u32();
            const rhinestones = pathReader.u32();
            pathReader.u32();
            if (outlineCount === 0) continue;
            const at = (x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
            const sx = pathReader.i32();
            const sy = pathReader.i32();
            const pts: number[] = [];
            let [cx, cy] = at(sx, sy);
            pts.push(cx, cy);
            for (let o = 0; o < outlineCount; o++) {
                const type = pathReader.u32();
                const n = pathReader.u32();
                for (let k = 0; k < n; k++) {
                    if (type === 0) {
                        [cx, cy] = at(pathReader.i32(), pathReader.i32());
                        pts.push(cx, cy);
                    } else {
                        const [ax, ay] = at(pathReader.i32(), pathReader.i32());
                        const [bx, by] = at(pathReader.i32(), pathReader.i32());
                        const [ex, ey] = at(pathReader.i32(), pathReader.i32());
                        const x0 = pts[pts.length - 2];
                        const y0 = pts[pts.length - 1];
                        for (let s = 1; s <= BEZIER_STEPS; s++) {
                            const t = s / BEZIER_STEPS;
                            const u = 1 - t;
                            pts.push(
                                u * u * u * x0 + 3 * u * u * t * ax + 3 * u * t * t * bx + t * t * t * ex,
                                u * u * u * y0 + 3 * u * u * t * ay + 3 * u * t * t * by + t * t * t * ey,
                            );
                        }
                    }
                }
            }
            void rhinestones;
            paths++;
            b.poly((tool & TOOL_DRAW) !== 0 ? draw : cut, pts, { closed: (tool & TOOL_OPEN) === 0 });
        }
    }

    b.info.push(['variant', tag.slice(1)]);
    b.info.push(['version', version]);
    if (longName) b.info.push(['name', longName]);
    if (author) b.info.push(['author', author]);
    if (copyright) b.info.push(['copyright', copyright]);
    b.info.push(['matSize', `${(width / 100).toFixed(1)} x ${(height / 100).toFixed(1)} mm`]);
    b.info.push(['pieces', String(offsets.length)]);
    b.info.push(['paths', String(paths)]);
    return b.finish();
}
