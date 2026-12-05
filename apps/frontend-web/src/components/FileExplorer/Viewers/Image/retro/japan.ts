import { ascii, checkSize, fail, newRgba, put, u16be, u16le, u32le, type Decoded } from './types';

// The three Japanese 16/256-colour formats of the PC-98 era whose algorithms are
// public: MAG (MAKI-chan v2), MAKI (v1, A and B) and Pi. Ported from the
// published decoders (wml2's mag/maki/pi modules, itself after the original
// authors' reference code). Q0/Q4 and the MAGIC-style .pic are not read.

type Rgb = [number, number, number];

/** 4-bit palettes are often stored in the high nibble only (0xF0 for full); stretch them. */
const stretchPalette = (pal: Rgb[]): Rgb[] =>
    pal.every((c) => c.every((v) => (v & 0x0f) === 0)) ? pal.map((c) => c.map((v) => v | (v >> 4)) as Rgb) : pal;

const indexedToRgba = (width: number, height: number, pixels: Uint8Array, palette: Rgb[]): Uint8ClampedArray => {
    const rgba = newRgba(width, height);
    for (let i = 0; i < width * height; i++) {
        const c = palette[pixels[i]] ?? [0, 0, 0];
        put(rgba, i, c[0], c[1], c[2]);
    }
    return rgba;
};

/** MAG v2 (.mag): flag A says which flag-B bytes change (XOR) from the line above; flag B picks, per 2 bytes of pixels, a copy from up to 16 lines back or a literal. */
export const decodeMag = (b: Uint8Array): Decoded => {
    if (b.length < 60 || ascii(b, 0, 6) !== 'MAKI02') return fail('not a MAG file');
    let top = 30;
    while (top < b.length && b[top] !== 0x1a) top++;
    top++; // the header's offsets count from the byte after 0x1A
    if (top + 32 > b.length) return fail('MAG header is cut');
    const screenmode = b[top + 3];
    const startX = u16le(b, top + 4);
    const startY = u16le(b, top + 6);
    const endX = u16le(b, top + 8);
    const endY = u16le(b, top + 10);
    const flagAOffset = top + u32le(b, top + 12);
    const flagBOffset = top + u32le(b, top + 16);
    const flagBSize = u32le(b, top + 20);
    const pixelOffset = top + u32le(b, top + 24);
    const pixelSize = u32le(b, top + 28);
    const ncolors = screenmode & 0x80 ? 256 : 16;
    const width = endX - startX + 1;
    const height = endY - startY + 1;
    checkSize(width, height);
    if (top + 32 + ncolors * 3 > b.length) return fail('MAG palette is cut');
    const palette: Rgb[] = [];
    for (let i = 0; i < ncolors; i++) palette.push([b[top + 32 + i * 3 + 1], b[top + 32 + i * 3], b[top + 32 + i * 3 + 2]]);
    let alignedStart: number;
    let xsize: number;
    if (ncolors === 256) {
        alignedStart = Math.floor(startX / 4) * 4;
        xsize = Math.floor((endX + 4) / 4) * 4 - alignedStart;
    } else {
        alignedStart = Math.floor(startX / 8) * 8;
        xsize = Math.floor((Math.floor((endX + 8) / 8) * 8 - alignedStart + 1) / 2);
    }
    const xBlocks = Math.floor(xsize / 4);
    const flagA = b.subarray(flagAOffset, flagAOffset + Math.ceil((xBlocks * height) / 8));
    const flagB = b.subarray(flagBOffset, flagBOffset + flagBSize);
    const pixelData = b.subarray(pixelOffset, pixelOffset + pixelSize);
    let fb = 0;
    let pd = 0;
    const flagMap = new Uint8Array(xBlocks + 1);
    const lineBuf = new Uint8Array(xsize * 16 + 2);
    const FX = [0, -1, -2, -4, 0, -1, 0, -1, -2, 0, -1, -2, 0, -1, -2, 0];
    const FY = [0, 0, 0, 0, -1, -1, -2, -2, -2, -4, -4, -4, -8, -8, -8, 0];
    let aIndex = 0;
    let bit = 0x80;
    let aCur = flagA[aIndex++] ?? 0;
    let j = 15;
    const pixels = new Uint8Array(width * height);
    const flag = new Int32Array(16);
    const word = (i: number): number => (i >= 0 && i * 2 + 1 < lineBuf.length ? lineBuf[i * 2] | (lineBuf[i * 2 + 1] << 8) : 0);
    const setWord = (i: number, v: number): void => {
        if (i >= 0 && i * 2 + 1 < lineBuf.length) { lineBuf[i * 2] = v & 255; lineBuf[i * 2 + 1] = v >> 8; }
    };
    for (let y = 0; y < height; y++) {
        j++;
        for (let i = 0; i < 16; i++) flag[i] = FX[i] * 2 + ((FY[i] + j) & 0xf) * xsize;
        const ftmp = flag[0];
        if (j === 16) j = 0;
        let x = 0;
        let map = 0;
        while (x < xsize) {
            if (aCur & bit) flagMap[map] ^= flagB[fb++] ?? 0;
            bit >>= 1;
            if (bit === 0) { bit = 0x80; aCur = flagA[aIndex++] ?? 0; }
            const fr = flagMap[map++];
            for (const nibble of [fr >> 4, fr & 15]) {
                const dst = ftmp + x;
                if (dst >= 0) {
                    let v: number;
                    if (nibble === 0) { v = (pixelData[pd] ?? 0) | ((pixelData[pd + 1] ?? 0) << 8); pd += 2; }
                    else { const src = flag[nibble] + x; v = src >= 0 ? word(src >> 1) : 0; }
                    setWord(dst >> 1, v);
                }
                x += 2;
            }
        }
        const row = y * width;
        if (ncolors === 256) {
            const off = ftmp + (startX - alignedStart);
            for (let k = 0; k < width; k++) pixels[row + k] = lineBuf[off + k] ?? 0;
        } else {
            const off = startX - alignedStart;
            for (let k = 0; k < width; k++) {
                const m = off + k;
                const c = lineBuf[ftmp + (m >> 1)] ?? 0;
                pixels[row + k] = m & 1 ? c & 15 : c >> 4;
            }
        }
    }
    const pal = ncolors === 16 ? stretchPalette(palette) : palette;
    return { width, height, rgba: indexedToRgba(width, height, pixels, pal), format: 'MAG', colors: ncolors };
};

/** MAKI v1 (.mki, MAKI01A/B): 16 colours, 4×4-pixel blocks marked by flag A with their nibble masks in flag B, then pixels XORed with the line 2 (A) or 4 (B) above. */
export const decodeMaki = (b: Uint8Array): Decoded => {
    const sig = ascii(b, 0, 8);
    if (b.length < 32 + 16 + 48 + 8 || (sig !== 'MAKI01A ' && sig !== 'MAKI01B ')) return fail('not a MAKI file');
    const mode = sig === 'MAKI01A ' ? 2 : 4;
    const flagBSize = u16be(b, 32);
    const expFlag = u16be(b, 38);
    const width = u16be(b, 44);
    const height = u16be(b, 46);
    checkSize(width, height);
    const palette: Rgb[] = [];
    for (let i = 0; i < 16; i++) palette.push([b[48 + i * 3 + 1], b[48 + i * 3], b[48 + i * 3 + 2]]);
    let cur = 96;
    const ll = expFlag & 1 ? Math.min(height, 200) : height;
    const flagA = b.subarray(cur, cur + Math.floor((width * ll) / 256));
    cur += flagA.length;
    const flagB = b.subarray(cur, cur + flagBSize);
    cur += flagBSize;
    const stride = width >> 4;
    const matrix = new Uint8Array(stride * ll);
    let w = 0;
    let s = 0;
    let p = 0;
    for (let yy = 0; yy < ll; yy += 4) {
        let t = s;
        for (let xx = 0; xx < stride; xx += 4) {
            for (let i of [0x80, 0x20, 0x08, 0x02]) {
                if (p >= flagA.length) break;
                if ((flagA[p] & i) && w + 1 < flagB.length) {
                    matrix[t] = flagB[w] & 0xf0;
                    matrix[t + stride] = (flagB[w] << 4) & 0xf0;
                    w++;
                    matrix[t + stride * 2] = flagB[w] & 0xf0;
                    matrix[t + stride * 3] = (flagB[w] << 4) & 0xf0;
                    w++;
                } else {
                    matrix[t] = 0; matrix[t + stride] = 0; matrix[t + stride * 2] = 0; matrix[t + stride * 3] = 0;
                }
                i >>= 1;
                if ((flagA[p] & i) && w + 1 < flagB.length) {
                    matrix[t] |= (flagB[w] >> 4) & 0x0f;
                    matrix[t + stride] |= flagB[w] & 0x0f;
                    w++;
                    matrix[t + stride * 2] |= (flagB[w] >> 4) & 0x0f;
                    matrix[t + stride * 3] |= flagB[w] & 0x0f;
                    w++;
                }
                t++;
            }
            p++;
        }
        s += stride * 4;
    }
    // lines[k] is the row k rows back; lines[0] is the one being made
    let lines = Array.from({ length: 5 }, () => new Uint8Array(width));
    const pixels = new Uint8Array(width * height);
    let mi = 0;
    for (let y = 0; y < ll; y++) {
        let x = 0;
        while (x < width && mi < matrix.length) {
            const value = matrix[mi];
            for (let bit = 7; bit >= 0 && x < width; bit--) {
                if ((value >> bit) & 1) {
                    const d = b[cur++] ?? 0;
                    lines[0][x] = ((d >> 4) & 15) ^ lines[mode][x];
                    x++;
                    if (x < width) { lines[0][x] = (d & 15) ^ lines[mode][x]; x++; }
                } else {
                    lines[0][x] = lines[mode][x];
                    x++;
                    if (x < width) { lines[0][x] = lines[mode][x]; x++; }
                }
            }
            mi++;
        }
        pixels.set(lines[0], y * width);
        lines = [lines[4], lines[0], lines[1], lines[2], lines[3]];
    }
    return { width, height, rgba: indexedToRgba(width, height, pixels, stretchPalette(palette)), format: `MAKI ${sig[6]}`, colors: 16 };
};

class WordBits {
    private word = 0;
    private left = 0;
    constructor(private readonly b: Uint8Array, private pos: number) {}
    bit(): number {
        if (this.left === 0) {
            this.word = ((this.b[this.pos] ?? 0) << 8) | (this.b[this.pos + 1] ?? 0);
            this.pos += 2;
            this.left = 16;
        }
        this.left--;
        return (this.word >> this.left) & 1;
    }
    bits(n: number): number {
        let v = 0;
        for (let i = 0; i < n; i++) v = (v << 1) | this.bit();
        return v;
    }
}

/** Pi (.pi): 16 or 256 colours, a move-to-front colour table per previous colour, and copies from five neighbouring positions. */
export const decodePi = (b: Uint8Array): Decoded => {
    if (b.length < 20 || b[0] !== 0x50 || b[1] !== 0x69) return fail('not a Pi file');
    let pos = 2;
    while (pos < b.length && b[pos] !== 0x1a) pos++;
    pos++;
    while (pos < b.length && b[pos] !== 0) pos++;
    pos++;
    const msb = b[pos];
    const plane = b[pos + 3];
    pos += 4 + 4;
    const systemLength = u16be(b, pos);
    pos += 2 + systemLength;
    const width = u16be(b, pos);
    const height = u16be(b, pos + 2);
    pos += 4;
    if (plane !== 4 && plane !== 8) return fail('unsupported Pi colour depth');
    checkSize(width, height);
    const colorCount = 1 << plane;
    let palette: Rgb[] = [];
    if (msb & 0x80) {
        for (let i = 0; i < colorCount; i++) {
            if (plane === 4) {
                const level = i & 8 ? 255 : 0x77;
                palette.push([i & 2 ? level : 0, i & 4 ? level : 0, i & 1 ? level : 0]);
            } else {
                palette.push([(((i & 0x1c) >> 2) * 255) / 7, (((i & 0xe0) >> 5) * 255) / 7, ((i & 3) * 255) / 3].map(Math.round) as Rgb);
            }
        }
    } else {
        if (pos + colorCount * 3 > b.length) return fail('Pi palette is cut');
        for (let i = 0; i < colorCount; i++) palette.push([b[pos + i * 3], b[pos + i * 3 + 1], b[pos + i * 3 + 2]]);
        pos += colorCount * 3;
        if (plane === 4) palette = stretchPalette(palette);
    }
    const bits = new WordBits(b, pos);
    const collength = plane - 1;
    const tables = Array.from({ length: colorCount }, (_, i) => Uint8Array.from({ length: colorCount }, (_, j) => (i - j + colorCount) & (colorCount - 1)));
    const take = (row: number, index: number): number => {
        const t = tables[row];
        if (!t || index >= t.length) return fail('Pi colour index out of range');
        const v = t[index];
        for (let i = index; i >= 1; i--) t[i] = t[i - 1];
        t[0] = v;
        return v;
    };
    const getLen = (): number => {
        let i = 0;
        while (bits.bit() && i < 24) i++;
        return i === 0 ? 1 : (1 << i) + bits.bits(i);
    };
    const getCol = (): number => {
        if (bits.bit()) return bits.bit() ? 1 : 0;
        let i = 1;
        while (i < collength && bits.bit()) i++;
        return bits.bits(i) + (1 << i);
    };
    const getPos = (): number => {
        if (!bits.bit()) return bits.bit() ? 1 : 0;
        if (!bits.bit()) return 2;
        return bits.bit() ? 4 : 3;
    };
    const pixels = new Uint8Array(width * height);
    let y = 0;
    if (width <= 2) {
        let x = 0;
        let cc = 0;
        while (y < height) {
            const cb = take(cc, getCol());
            pixels[y * width + x] = cb;
            cc = cb;
            if (++x === width) { x = 0; y++; }
        }
    } else {
        const lx = [width * 2 - 2, width, 0, width + 1, width - 1, width * 2 - 4];
        const buf = new Uint8Array(width * 3 + 2);
        const c1 = take(0, getCol());
        const c2 = take(c1, getCol());
        for (let i = 0; i < width * 3; i += 2) { buf[i] = c1; buf[i + 1] = c2; }
        let x = 0;
        let bpos = 6;
        const endRow = (): boolean => {
            pixels.set(buf.subarray(width * 2, width * 3), y * width);
            y++;
            if (y >= height) return true;
            buf.copyWithin(0, width, width * 3);
            return false;
        };
        outer: while (y < height) {
            for (;;) {
                const posCode = getPos();
                if (posCode === bpos) break;
                let flag = posCode;
                let len = getLen() * 2;
                if (posCode === 0 && buf[width * 2 + x - 1] !== buf[width * 2 + x - 2]) flag = 5;
                const offset = lx[flag];
                while (len > 0) {
                    const span = Math.min(len, width - x);
                    for (let i = 0; i < span; i++) buf[width * 2 + x + i] = buf[x + offset + i];
                    x += span;
                    len -= span;
                    if (x === width) {
                        if (endRow()) break outer;
                        x = 0;
                    }
                }
                bpos = posCode;
            }
            bpos = 6;
            let cc2 = buf[width * 2 + x - 1];
            for (;;) {
                const p1 = take(cc2, getCol());
                cc2 = take(p1, getCol());
                buf[width * 2 + x] = p1;
                if (x + 1 < width) buf[width * 2 + x + 1] = cc2;
                x += 2;
                if (x >= width) {
                    if (endRow()) break outer;
                    if (x > width) { buf[width * 2] = cc2; x = 1; } else x = 0;
                }
                if (!bits.bit()) break;
            }
        }
    }
    return { width, height, rgba: indexedToRgba(width, height, pixels, palette), format: 'Pi', colors: colorCount };
};
