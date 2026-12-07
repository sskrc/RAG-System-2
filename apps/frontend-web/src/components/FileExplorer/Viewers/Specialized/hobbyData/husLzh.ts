// The compression of Husqvarna Viking HUS and VIP files: an LZ77 + Huffman scheme in blocks
// (the Dixie / "LHA lh5"-like coder, after pyembroidery's EmbCompress). Three streams in a file
// (commands, x, y) are each packed this way.

class Huffman {
    private readonly table: number[] = [];
    private readonly width: number;

    constructor(private readonly lengths: number[] | null, private readonly single = 0) {
        this.width = lengths ? Math.max(...lengths) : 0;
        if (!lengths) return;
        if (this.width < 1 || this.width > 16) throw new Error('bad huffman table');
        let size = 1 << this.width;
        for (let bits = 1; bits <= this.width; bits++) {
            size /= 2;
            lengths.forEach((len, index) => { if (len === bits) for (let k = 0; k < size; k++) this.table.push(index); });
        }
    }

    /** The symbol and its code length for the next 16 bits. */
    lookup(bits16: number): [number, number] {
        if (!this.lengths) return [this.single, 0];
        const symbol = this.table[bits16 >> (16 - this.width)];
        if (symbol === undefined) throw new Error('bad huffman code');
        return [symbol, this.lengths[symbol]];
    }
}

class Coder {
    pos = 0;
    private blockLeft = -1;
    private chars!: Huffman;
    private dists!: Huffman;

    constructor(private readonly data: Uint8Array) {}

    private peek(n: number): number {
        const i = this.pos >> 3;
        const d = this.data;
        const word = (((d[i] ?? 0) << 24) | ((d[i + 1] ?? 0) << 16) | ((d[i + 2] ?? 0) << 8) | (d[i + 3] ?? 0)) >>> 0;
        return (word >>> (32 - (this.pos & 7) - n)) & ((1 << n) - 1);
    }

    private pop(n: number): number {
        const v = this.peek(n);
        this.pos += n;
        return v;
    }

    private variableLength(): number {
        let m = this.pop(3);
        if (m !== 7) return m;
        for (let q = 0; q < 13 && this.pop(1) === 1; q++) m++;
        return m;
    }

    private loadBlock() {
        this.blockLeft = this.pop(16);
        // Huffman table of the code lengths of the characters
        let count = this.pop(5);
        let lengthCoder: Huffman;
        if (count === 0) lengthCoder = new Huffman(null, this.pop(5));
        else {
            const lengths = new Array<number>(count).fill(0);
            for (let i = 0; i < count; i++) {
                if (i === 3) i += this.pop(2);
                if (i < count) lengths[i] = this.variableLength();
            }
            lengthCoder = new Huffman(lengths);
        }
        // the characters (0-255 literals, 256+ matches, 510 the end)
        count = this.pop(9);
        if (count === 0) this.chars = new Huffman(null, this.pop(9));
        else {
            const lengths = new Array<number>(count).fill(0);
            for (let i = 0; i < count;) {
                const [c, used] = lengthCoder.lookup(this.peek(16));
                this.pos += used;
                if (c === 0) i += 1;
                else if (c === 1) i += 3 + this.pop(4);
                else if (c === 2) i += 20 + this.pop(9);
                else lengths[i++] = c - 2;
            }
            this.chars = new Huffman(lengths);
        }
        // the distances
        count = this.pop(5);
        if (count === 0) this.dists = new Huffman(null, this.pop(5));
        else {
            const lengths: number[] = [];
            for (let i = 0; i < count; i++) lengths.push(this.variableLength());
            this.dists = new Huffman(lengths);
        }
    }

    private token(): number {
        if (this.blockLeft <= 0) this.loadBlock();
        this.blockLeft--;
        const [c, used] = this.chars.lookup(this.peek(16));
        this.pos += used;
        return c;
    }

    private distance(): number {
        const [d, used] = this.dists.lookup(this.peek(16));
        this.pos += used;
        if (d === 0) return 0;
        return (1 << (d - 1)) + this.pop(d - 1);
    }

    decode(size: number): Uint8Array {
        const out: number[] = [];
        const total = this.data.length * 8;
        while (total > this.pos && out.length < size) {
            const c = this.token();
            if (c <= 255) out.push(c);
            else if (c === 510) break;
            else {
                const length = c - 253;
                const back = this.distance() + 1;
                if (back > out.length) throw new Error('bad back-reference');
                for (let i = 0; i < length && out.length < size; i++) out.push(out[out.length - back]);
            }
        }
        return Uint8Array.from(out);
    }
}

/** Unpack one stream into at most `size` bytes. */
export function husExpand(data: Uint8Array, size: number): Uint8Array {
    return new Coder(data).decode(size);
}
