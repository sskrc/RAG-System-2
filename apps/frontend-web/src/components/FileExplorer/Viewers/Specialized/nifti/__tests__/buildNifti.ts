// Programmatic NIfTI-1 / NIfTI-2 writer for the tests: tiny, synthetic,
// format-correct files built byte by byte (no binary fixtures in the repo).

export interface BuildOptions {
    version?: 1 | 2;
    littleEndian?: boolean;
    dim: number[]; // [nx, ny, nz, (nt)]
    datatype: number;
    values: number[]; // voxel values, i fastest (RGB: 3 per voxel)
    pixdim?: number[]; // [qfac, dx, dy, dz, dt]
    sclSlope?: number;
    sclInter?: number;
    calMin?: number;
    calMax?: number;
    qformCode?: number;
    sformCode?: number;
    quatern?: [number, number, number];
    qoffset?: [number, number, number];
    srow?: number[][];
    xyztUnits?: number;
    intentCode?: number;
    descrip?: string;
    magic?: string;
    voxOffset?: number;
}

const BYTES: Record<number, number> = { 2: 1, 4: 2, 8: 4, 16: 4, 64: 8, 128: 1, 256: 1, 512: 2, 768: 4, 1024: 8 };

export function buildNifti(o: BuildOptions): Uint8Array {
    const v2 = o.version === 2;
    const le = o.littleEndian ?? true;
    const hdr = v2 ? 540 : 348;
    const voxOffset = o.voxOffset ?? (v2 ? 544 : 352);
    const bpv = BYTES[o.datatype];
    const buf = new ArrayBuffer(voxOffset + o.values.length * bpv);
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);
    const str = (off: number, s: string) => { for (let i = 0; i < s.length; i++) u8[off + i] = s.charCodeAt(i); };
    const dim = [o.dim.length, ...o.dim];
    while (dim.length < 8) dim.push(1);
    const pix = [...(o.pixdim ?? [1, 1, 1, 1])];
    while (pix.length < 8) pix.push(1);

    dv.setInt32(0, hdr, le);
    if (!v2) {
        dim.forEach((d, i) => dv.setInt16(40 + i * 2, d, le));
        dv.setInt16(68, o.intentCode ?? 0, le);
        dv.setInt16(70, o.datatype, le);
        dv.setInt16(72, bpv * 8 * (o.datatype === 128 ? 3 : 1), le);
        pix.forEach((p, i) => dv.setFloat32(76 + i * 4, p, le));
        dv.setFloat32(108, voxOffset, le);
        dv.setFloat32(112, o.sclSlope ?? 0, le);
        dv.setFloat32(116, o.sclInter ?? 0, le);
        u8[123] = o.xyztUnits ?? 10;
        dv.setFloat32(124, o.calMax ?? 0, le);
        dv.setFloat32(128, o.calMin ?? 0, le);
        str(148, o.descrip ?? '');
        dv.setInt16(252, o.qformCode ?? 0, le);
        dv.setInt16(254, o.sformCode ?? 0, le);
        (o.quatern ?? [0, 0, 0]).forEach((q, i) => dv.setFloat32(256 + i * 4, q, le));
        (o.qoffset ?? [0, 0, 0]).forEach((q, i) => dv.setFloat32(268 + i * 4, q, le));
        (o.srow ?? [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]).forEach((r, ri) =>
            r.forEach((x, c) => dv.setFloat32(280 + ri * 16 + c * 4, x, le)));
        str(344, o.magic ?? 'n+1\0');
    } else {
        str(4, o.magic ?? 'n+2\0\r\n\x1a\n');
        dv.setInt16(12, o.datatype, le);
        dv.setInt16(14, bpv * 8, le);
        dim.forEach((d, i) => dv.setBigInt64(16 + i * 8, BigInt(d), le));
        pix.forEach((p, i) => dv.setFloat64(104 + i * 8, p, le));
        dv.setBigInt64(168, BigInt(voxOffset), le);
        dv.setFloat64(176, o.sclSlope ?? 0, le);
        dv.setFloat64(184, o.sclInter ?? 0, le);
        dv.setFloat64(192, o.calMax ?? 0, le);
        dv.setFloat64(200, o.calMin ?? 0, le);
        str(240, o.descrip ?? '');
        dv.setInt32(344, o.qformCode ?? 0, le);
        dv.setInt32(348, o.sformCode ?? 0, le);
        (o.quatern ?? [0, 0, 0]).forEach((q, i) => dv.setFloat64(352 + i * 8, q, le));
        (o.qoffset ?? [0, 0, 0]).forEach((q, i) => dv.setFloat64(376 + i * 8, q, le));
        (o.srow ?? [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]).forEach((r, ri) =>
            r.forEach((x, c) => dv.setFloat64(400 + ri * 32 + c * 8, x, le)));
        dv.setInt32(500, o.xyztUnits ?? 10, le);
        dv.setInt32(504, o.intentCode ?? 0, le);
    }

    o.values.forEach((v, n) => {
        const off = voxOffset + n * bpv;
        switch (o.datatype) {
            case 2: case 128: dv.setUint8(off, v); break;
            case 256: dv.setInt8(off, v); break;
            case 4: dv.setInt16(off, v, le); break;
            case 512: dv.setUint16(off, v, le); break;
            case 8: dv.setInt32(off, v, le); break;
            case 768: dv.setUint32(off, v, le); break;
            case 16: dv.setFloat32(off, v, le); break;
            case 64: dv.setFloat64(off, v, le); break;
            case 1024: dv.setBigInt64(off, BigInt(v), le); break;
        }
    });
    return u8;
}

/** value(i,j,k) = 100k + 10j + i, a volume where every voxel says where it is. */
export const coordValues = (nx: number, ny: number, nz: number, nt = 1): number[] => {
    const out: number[] = [];
    for (let t = 0; t < nt; t++)
        for (let k = 0; k < nz; k++)
            for (let j = 0; j < ny; j++)
                for (let i = 0; i < nx; i++) out.push(1000 * t + 100 * k + 10 * j + i);
    return out;
};
