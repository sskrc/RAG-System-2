// IVF (`.ivf`): the 32-byte header and length-prefixed frames of the VP8, VP9 and
// AV1 test streams (libvpx, libaom, ffmpeg). The browser's WebCodecs decodes them.

export interface IvfFrame { offset: number; size: number; pts: number; key: boolean }

export interface IvfFile {
    fourcc: string;
    /** WebCodecs codec string for the stream, or '' for a codec this reader does not know. */
    codec: string;
    width: number;
    height: number;
    timebaseNum: number;
    timebaseDen: number;
    frameCountHeader: number;
    frames: IvfFrame[];
    /** Seconds a frame lasts, from the time base. */
    frameSeconds: number;
}

const MAX_FRAMES = 20000;

const le16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const le32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

const CODECS: Record<string, string> = { VP80: 'vp8', VP90: 'vp09.00.10.08', AV01: 'av01.0.04M.08' };

function isKey(fourcc: string, b: Uint8Array, at: number, size: number): boolean {
    if (size === 0) return false;
    const first = b[at];
    if (fourcc === 'VP80') return (first & 1) === 0;
    if (fourcc === 'VP90') return (first >> 6) === 2 && (first & 0x08) === 0 && (first & 0x04) === 0;
    if (fourcc === 'AV01') {
        // A sequence header OBU (type 1) marks the start of a coded video sequence.
        let p = at;
        const end = at + size;
        while (p < end) {
            const header = b[p++];
            const type = (header >> 3) & 0xf;
            if (header & 0x04) p++;
            let len = 0;
            if (header & 0x02) {
                for (let shift = 0; p < end; shift += 7) {
                    const c = b[p++];
                    len |= (c & 0x7f) << shift;
                    if (!(c & 0x80)) break;
                }
            } else len = end - p;
            if (type === 1) return true;
            p += len;
        }
    }
    return false;
}

export function parseIvf(b: Uint8Array): IvfFile {
    if (b.length < 32 || String.fromCharCode(b[0], b[1], b[2], b[3]) !== 'DKIF') throw new Error('not an IVF file');
    const headerLen = le16(b, 6) || 32;
    const fourcc = String.fromCharCode(b[8], b[9], b[10], b[11]);
    const timebaseDen = le32(b, 16);
    const timebaseNum = le32(b, 20);
    const frames: IvfFrame[] = [];
    let p = headerLen;
    while (p + 12 <= b.length && frames.length < MAX_FRAMES) {
        const size = le32(b, p);
        const pts = le32(b, p + 4) + le32(b, p + 8) * 2 ** 32;
        if (p + 12 + size > b.length) break;
        frames.push({ offset: p + 12, size, pts, key: frames.length === 0 || isKey(fourcc, b, p + 12, size) });
        p += 12 + size;
    }
    const step = frames.length > 1 ? frames[1].pts - frames[0].pts : 1;
    return {
        fourcc, codec: CODECS[fourcc] ?? '', width: le16(b, 12), height: le16(b, 14), timebaseNum, timebaseDen,
        frameCountHeader: le32(b, 24), frames,
        frameSeconds: timebaseDen > 0 ? Math.max(0.001, (Math.max(1, step) * timebaseNum) / timebaseDen) : 0.04,
    };
}
