import { describe, expect, it } from 'vitest';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { checkTdsChunkTree } from '../Specialized/tdsChunkTree';

/* A .3ds writer: little-endian chunks of (id u16, size u32 including the header, payload). */
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const f32 = (v: number) => [...new Uint8Array(new Float32Array([v]).buffer)];
const chunk = (id: number, ...payload: number[][]): number[] => {
    const body = payload.flat();
    return [...u16(id), ...u32(6 + body.length), ...body];
};
/** A chunk whose size field says `size`, whatever it holds. */
const lying = (id: number, size: number, ...payload: number[][]): number[] => [...u16(id), ...u32(size), ...payload.flat()];
const str = (s: string) => [...[...s].map(c => c.charCodeAt(0)), 0];

const triangle = () => chunk(0x4100,                              // N_TRI_OBJECT
    chunk(0x4110, u16(3), f32(0), f32(0), f32(0), f32(1), f32(0), f32(0), f32(0), f32(1), f32(0)), // POINT_ARRAY
    chunk(0x4120, u16(1), u16(0), u16(1), u16(2), u16(0)),         // FACE_ARRAY
);
const file = (...mdata: number[][]) => new Uint8Array(chunk(0x4d4d, chunk(0x3d3d, ...mdata))).buffer;

describe('checkTdsChunkTree (PA-237)', () => {
    it('accepts a well-formed file, which TDSLoader then reads', () => {
        const buf = file(chunk(0x4000, str('tri'), triangle()));
        expect(() => checkTdsChunkTree(buf)).not.toThrow();
        const group = new TDSLoader().parse(buf, '');
        expect(group.children).toHaveLength(1);
    });

    it('refuses a zero-size chunk inside the mesh data, which TDSLoader reads for ever', () => {
        const buf = file(lying(0x4000, 0, str('x')));
        expect(() => checkTdsChunkTree(buf)).toThrow(/size 0/);
    });

    it('finds a zero-size chunk at every level the loader loops over', () => {
        const cases: number[][] = [
            // inside a named object
            chunk(0x4000, str('a'), lying(0x4100, 0)),
            // inside a triangle mesh
            chunk(0x4000, str('b'), chunk(0x4100, lying(0x4110, 0))),
            // after the faces of a face array
            chunk(0x4000, str('c'), chunk(0x4100, chunk(0x4120, u16(0), lying(0x4130, 0)))),
            // inside a material and inside its texture map
            chunk(0xafff, lying(0xa000, 0)),
            chunk(0xafff, chunk(0xa200, lying(0xa300, 0))),
        ];
        for (const c of cases) expect(() => checkTdsChunkTree(file(c))).toThrow(/size 0/);
    });

    it('refuses sizes 1 to 5 as well, which creep through the file a byte at a time', () => {
        expect(() => checkTdsChunkTree(file(lying(0x4000, 3, str('x'))))).toThrow(/size 3/);
    });

    it('refuses an object name that never ends', () => {
        expect(() => checkTdsChunkTree(new Uint8Array(chunk(0x4d4d, chunk(0x3d3d, lying(0x4000, 100, [65, 65, 65])))).buffer))
            .toThrow(/not terminated/);
    });

    it('leaves chunks the loader does not loop over alone, and sizes past the end of the file', () => {
        // Bytes shaped like a zero-size chunk inside a leaf (MESH_VERSION) are
        // data to the loader; a size running past the file just ends the
        // loop, in the loader as here.
        expect(() => checkTdsChunkTree(file(chunk(0x3d3e, lying(0x4000, 0)), chunk(0x4000, str('t'), triangle())))).not.toThrow();
        expect(() => checkTdsChunkTree(new Uint8Array(lying(0x4d4d, 0xffffffff, chunk(0x3d3d))).buffer)).not.toThrow();
    });

    it('ignores a file that is not a 3DS main chunk', () => {
        expect(() => checkTdsChunkTree(new Uint8Array(lying(0x1234, 0)).buffer)).not.toThrow();
    });
});
