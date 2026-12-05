/**
 * GROMACS .xtc: big-endian XDR frames of compressed coordinates. The
 * decompressor is a port of xdrfile's `xdrfile_decompress_coord_float`
 * (BSD-licensed, the same algorithm GROMACS uses): coordinates are integers
 * at a stated precision, written as a first absolute atom and then runs of
 * small deltas, with the delta width adapting as it goes.
 */

const MAGIC = 1995;
const FIRSTIDX = 9;
const MAGICINTS = [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 10, 12, 16, 20, 25, 32, 40, 50, 64, 80, 101, 128, 161, 203, 256, 322, 406, 512, 645, 812, 1024, 1290,
    1625, 2048, 2580, 3250, 4096, 5160, 6501, 8192, 10321, 13003, 16384, 20642, 26007, 32768, 41285, 52015, 65536, 82570, 104030,
    131072, 165140, 208060, 262144, 330280, 416120, 524288, 660561, 832241, 1048576, 1321122, 1664482, 2097152, 2642245, 3328964,
    4194304, 5284491, 6657928, 8388608, 10568983, 13315856, 16777216,
];

export interface XtcFrame {
    step: number;
    time: number;
    /** Nanometres, x y z per atom. */
    coords: Float32Array;
    /** 3 x 3 box, row-major, nm. */
    box: Float32Array;
}

export interface XtcIndex {
    natoms: number;
    /** Byte offset of every complete frame. */
    offsets: number[];
    truncated: boolean;
}

const pad4 = (n: number) => (n + 3) & ~3;

export function indexXtc(b: Uint8Array): XtcIndex {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const offsets: number[] = [];
    let natoms = 0;
    let p = 0;
    let truncated = false;
    while (p + 56 <= b.length) {
        if (dv.getInt32(p) !== MAGIC) { if (offsets.length === 0) throw new Error('xtc magic'); break; }
        const n = dv.getInt32(p + 4);
        if (n <= 0) break;
        if (natoms === 0) natoms = n;
        else if (n !== natoms) break;
        let end: number;
        if (n <= 9) end = p + 56 + n * 12;
        else {
            if (p + 92 > b.length) { truncated = true; break; }
            end = p + 92 + pad4(dv.getInt32(p + 88));
        }
        if (end > b.length) { truncated = true; break; }
        offsets.push(p);
        p = end;
    }
    if (offsets.length === 0) throw new Error('xtc frame');
    return { natoms, offsets, truncated };
}

class Bits {
    cnt = 0;
    lastBits = 0;
    lastByte = 0;
    constructor(private buf: Uint8Array, private base: number) {}

    private byte(): number {
        const v = this.buf[this.base + this.cnt++];
        if (v === undefined) throw new Error('xtc data');
        return v;
    }

    receive(nbits: number): number {
        let n = nbits;
        let num = 0;
        while (n >= 8) {
            this.lastByte = ((this.lastByte << 8) | this.byte()) | 0;
            num = (num | ((this.lastByte >>> this.lastBits) << (n - 8))) | 0;
            n -= 8;
        }
        if (n > 0) {
            if (this.lastBits < n) {
                this.lastBits += 8;
                this.lastByte = ((this.lastByte << 8) | this.byte()) | 0;
            }
            this.lastBits -= n;
            num = (num | ((this.lastByte >>> this.lastBits) & ((1 << n) - 1))) | 0;
        }
        return (nbits >= 32 ? num : num & ((1 << nbits) - 1)) >>> 0;
    }

    /** Three integers packed in one number whose radix per integer is `sizes`. */
    receiveInts(nbits: number, sizes: ArrayLike<number>, out: Int32Array): void {
        const bytes = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let nbytes = 0;
        let bits = nbits;
        while (bits > 8) { bytes[nbytes++] = this.receive(8); bits -= 8; }
        if (bits > 0) bytes[nbytes++] = this.receive(bits);
        for (let i = 2; i > 0; i--) {
            let num = 0;
            for (let j = nbytes - 1; j >= 0; j--) {
                num = num * 256 + bytes[j];
                const q = Math.floor(num / sizes[i]);
                bytes[j] = q;
                num -= q * sizes[i];
            }
            out[i] = num;
        }
        out[0] = (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) | 0;
    }
}

const sizeOfInt = (size: number): number => {
    let num = 1;
    let bits = 0;
    while (size >= num && bits < 32) { bits++; num *= 2; }
    return bits;
};

const sizeOfInts = (sizes: number[]): number => {
    const bytes = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    let nbytes = 1;
    for (const s of sizes) {
        let tmp = 0;
        let cnt = 0;
        for (; cnt < nbytes; cnt++) {
            tmp = bytes[cnt] * s + tmp;
            bytes[cnt] = tmp & 0xff;
            tmp = Math.floor(tmp / 256);
        }
        while (tmp !== 0) { bytes[cnt++] = tmp & 0xff; tmp = Math.floor(tmp / 256); }
        nbytes = cnt;
    }
    let num = 1;
    let bits = 0;
    nbytes--;
    while (bytes[nbytes] >= num) { bits++; num *= 2; }
    return bits + nbytes * 8;
};

export function readXtcFrame(b: Uint8Array, at: number, natoms: number): XtcFrame {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const step = dv.getInt32(at + 8);
    const time = dv.getFloat32(at + 12);
    const box = new Float32Array(9);
    for (let i = 0; i < 9; i++) box[i] = dv.getFloat32(at + 16 + i * 4);
    const coords = new Float32Array(natoms * 3);
    if (natoms <= 9) {
        for (let i = 0; i < natoms * 3; i++) coords[i] = dv.getFloat32(at + 56 + i * 4);
        return { step, time, coords, box };
    }
    const precision = dv.getFloat32(at + 56);
    const inv = 1 / precision;
    const minint = [dv.getInt32(at + 60), dv.getInt32(at + 64), dv.getInt32(at + 68)];
    const maxint = [dv.getInt32(at + 72), dv.getInt32(at + 76), dv.getInt32(at + 80)];
    let smallidx = dv.getInt32(at + 84);
    const sizeint = [maxint[0] - minint[0] + 1, maxint[1] - minint[1] + 1, maxint[2] - minint[2] + 1];
    let bitsize = 0;
    const bitsizeint = [0, 0, 0];
    if ((sizeint[0] | sizeint[1] | sizeint[2]) > 0xffffff) {
        bitsizeint[0] = sizeOfInt(sizeint[0]);
        bitsizeint[1] = sizeOfInt(sizeint[1]);
        bitsizeint[2] = sizeOfInt(sizeint[2]);
    } else bitsize = sizeOfInts(sizeint);
    if (smallidx < FIRSTIDX || smallidx >= MAGICINTS.length) throw new Error('xtc smallidx');
    let smaller = MAGICINTS[Math.max(FIRSTIDX, smallidx - 1)] >> 1;
    let smallnum = MAGICINTS[smallidx] >> 1;
    const sizesmall = [MAGICINTS[smallidx], MAGICINTS[smallidx], MAGICINTS[smallidx]];
    const bits = new Bits(b, at + 92);
    const cur = new Int32Array(3);
    const prev = new Int32Array(3);
    let out = 0;
    let i = 0;
    let run = 0;
    const put = (x: number, y: number, z: number) => {
        coords[out++] = x * inv; coords[out++] = y * inv; coords[out++] = z * inv;
    };
    while (i < natoms) {
        if (bitsize === 0) { cur[0] = bits.receive(bitsizeint[0]); cur[1] = bits.receive(bitsizeint[1]); cur[2] = bits.receive(bitsizeint[2]); }
        else bits.receiveInts(bitsize, sizeint, cur);
        i++;
        cur[0] += minint[0]; cur[1] += minint[1]; cur[2] += minint[2];
        prev[0] = cur[0]; prev[1] = cur[1]; prev[2] = cur[2];
        const flag = bits.receive(1);
        let isSmaller = 0;
        if (flag === 1) {
            run = bits.receive(5);
            isSmaller = run % 3;
            run -= isSmaller;
            isSmaller--;
        }
        if (run > 0) {
            for (let k = 0; k < run; k += 3) {
                bits.receiveInts(smallidx, sizesmall, cur);
                i++;
                cur[0] += prev[0] - smallnum; cur[1] += prev[1] - smallnum; cur[2] += prev[2] - smallnum;
                if (k === 0) {
                    // The writer swaps the first two atoms of a run (water: O and H).
                    let t = cur[0]; cur[0] = prev[0]; prev[0] = t;
                    t = cur[1]; cur[1] = prev[1]; prev[1] = t;
                    t = cur[2]; cur[2] = prev[2]; prev[2] = t;
                    put(prev[0], prev[1], prev[2]);
                } else { prev[0] = cur[0]; prev[1] = cur[1]; prev[2] = cur[2]; }
                put(cur[0], cur[1], cur[2]);
            }
        } else put(cur[0], cur[1], cur[2]);
        smallidx += isSmaller;
        if (smallidx < FIRSTIDX || smallidx >= MAGICINTS.length) throw new Error('xtc smallidx');
        if (isSmaller < 0) {
            smallnum = smaller;
            smaller = smallidx > FIRSTIDX ? MAGICINTS[smallidx - 1] >> 1 : 0;
        } else if (isSmaller > 0) {
            smaller = smallnum;
            smallnum = MAGICINTS[smallidx] >> 1;
        }
        sizesmall[0] = sizesmall[1] = sizesmall[2] = MAGICINTS[smallidx];
    }
    return { step, time, coords, box };
}
