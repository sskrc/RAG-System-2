// Check a .3ds file's chunk tree before three's TDSLoader walks it.
//
// TDSLoader reads sub-chunks with `position += next.size` and loops
// `while (next)`, so a sub-chunk whose size field is 0 is read again and
// again, for ever, on the main thread (PA-237); sizes 1 to 5 creep forward by
// re-reading their own header bytes as the next chunk. This walks exactly the
// chunks the loader loops over (three r183) and refuses the file if any of
// them could not advance. Every step here moves at least 6 bytes, and the
// nesting is fixed by the format, so the check is linear in the file.

const M3DMAGIC = 0x4d4d;
const MLIBMAGIC = 0x3daa;
const CMAGIC = 0xc23d;
const MDATA = 0x3d3d;
const NAMED_OBJECT = 0x4000;
const N_TRI_OBJECT = 0x4100;
const FACE_ARRAY = 0x4120;
const MAT_ENTRY = 0xafff;
/** The texture chunks readMap loops over. */
const MAP_CHUNKS = new Set([0xa200, 0xa204, 0xa210, 0xa230]);

const HEADER = 6;

export class TdsChunkError extends Error {
    constructor(message: string) {
        super(`Corrupt 3DS file: ${message}`);
        this.name = 'TdsChunkError';
    }
}

export function checkTdsChunkTree(buffer: ArrayBuffer): void {
    const view = new DataView(buffer);
    const length = buffer.byteLength;

    /**
     * The sub-chunks of one chunk, as TDSLoader's `readChunk` loop sees them:
     * from `start` while the position is before `end` (the parent's stated
     * end, not clamped to the file) and a whole header can still be read.
     */
    const eachChild = (start: number, end: number, visit: (id: number, at: number, size: number) => void) => {
        let pos = start;
        while (pos < end && pos + HEADER <= length) {
            const id = view.getUint16(pos, true);
            const size = view.getUint32(pos + 2, true);
            if (size < HEADER) {
                throw new TdsChunkError(`chunk 0x${id.toString(16)} at ${pos} has size ${size}`);
            }
            visit(id, pos, size);
            pos += size;
        }
    };

    const mapChunk = (at: number, size: number) => eachChild(at + HEADER, at + size, () => {});

    const materialEntry = (at: number, size: number) => eachChild(at + HEADER, at + size, (id, cAt, cSize) => {
        if (MAP_CHUNKS.has(id)) mapChunk(cAt, cSize);
    });

    const faceArray = (at: number, size: number) => {
        // A face count, then four words per face, then material groups.
        if (at + HEADER + 2 > length) return;
        const faces = view.getUint16(at + HEADER, true);
        eachChild(at + HEADER + 2 + faces * 8, at + size, () => {});
    };

    const triObject = (at: number, size: number) => eachChild(at + HEADER, at + size, (id, cAt, cSize) => {
        if (id === FACE_ARRAY) faceArray(cAt, cSize);
    });

    const namedObject = (at: number, size: number) => {
        // The object's name comes first, NUL-terminated.
        let pos = at + HEADER;
        while (pos < length && view.getUint8(pos) !== 0) pos++;
        if (pos >= length) throw new TdsChunkError(`object name at ${at + HEADER} is not terminated`);
        eachChild(pos + 1, at + size, (id, cAt, cSize) => {
            if (id === N_TRI_OBJECT) triObject(cAt, cSize);
        });
    };

    const meshData = (at: number, size: number) => eachChild(at + HEADER, at + size, (id, cAt, cSize) => {
        if (id === NAMED_OBJECT) namedObject(cAt, cSize);
        else if (id === MAT_ENTRY) materialEntry(cAt, cSize);
    });

    if (length < HEADER) throw new TdsChunkError('shorter than a chunk header');
    const rootId = view.getUint16(0, true);
    // Anything else is not read at all by the loader (an empty model).
    if (rootId !== M3DMAGIC && rootId !== MLIBMAGIC && rootId !== CMAGIC) return;
    eachChild(HEADER, view.getUint32(2, true), (id, at, size) => {
        if (id === MDATA) meshData(at, size);
    });
}
