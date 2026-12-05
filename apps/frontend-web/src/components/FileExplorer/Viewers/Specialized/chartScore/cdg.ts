/**
 * CD+G (`.cdg`): the karaoke graphics track of a CD. A stream of 24-byte packets, 300 a second:
 * command byte (& 0x3F = 9 for graphics), instruction, 2 parity bytes, 16 data bytes, 4 parity.
 * The screen is 300 x 216 pixels of 16 palette colours (the inner 288 x 192 is the picture, the
 * rest the border). Instructions: 1 memory preset, 2 border preset, 6 and 38 tile block (normal
 * and XOR, 12 x 6 pixels), 20 and 24 scroll (preset, copy), 30 and 31 load the palette (low and
 * high eight), 28 define transparent colour (ignored).
 * https://jbum.com/cdg_revealed.html
 */

export const CDG_WIDTH = 300;
export const CDG_HEIGHT = 216;
export const CDG_PACKETS_PER_SECOND = 300;
const PACKET = 24;
const BORDER_X = 6;
const BORDER_Y = 12;

export class CdgDecoder {
    readonly packets: number;
    private readonly bytes: Uint8Array;
    private readonly index = new Uint8Array(CDG_WIDTH * CDG_HEIGHT);
    private readonly clut = new Uint8Array(16 * 3);
    private position = 0;

    constructor(bytes: Uint8Array) {
        this.bytes = bytes;
        this.packets = Math.floor(bytes.length / PACKET);
    }

    get seconds(): number {
        return this.packets / CDG_PACKETS_PER_SECOND;
    }

    private reset(): void {
        this.index.fill(0);
        this.clut.fill(0);
        this.position = 0;
    }

    /** Bring the screen to the state after `packet` packets (rewinding when it is behind). */
    seek(packet: number): void {
        const target = Math.max(0, Math.min(this.packets, Math.floor(packet)));
        if (target < this.position) this.reset();
        while (this.position < target) this.apply(this.position++);
    }

    private apply(n: number): void {
        const o = n * PACKET;
        const b = this.bytes;
        if ((b[o] & 0x3f) !== 9) return;
        const instruction = b[o + 1] & 0x3f;
        const d = o + 4;
        switch (instruction) {
            case 1: this.index.fill(b[d] & 15); break;
            case 2: this.border(b[d] & 15); break;
            case 6: this.tile(d, false); break;
            case 38: this.tile(d, true); break;
            case 20: this.scroll(d, false); break;
            case 24: this.scroll(d, true); break;
            case 30: this.palette(d, 0); break;
            case 31: this.palette(d, 8); break;
            default: break;
        }
    }

    private border(color: number): void {
        for (let y = 0; y < CDG_HEIGHT; y++) {
            for (let x = 0; x < CDG_WIDTH; x++) {
                if (y < BORDER_Y || y >= CDG_HEIGHT - BORDER_Y || x < BORDER_X || x >= CDG_WIDTH - BORDER_X) this.index[y * CDG_WIDTH + x] = color;
            }
        }
    }

    private tile(d: number, xor: boolean): void {
        const b = this.bytes;
        const c0 = b[d] & 15;
        const c1 = b[d + 1] & 15;
        const row = (b[d + 2] & 31) * 12;
        const col = (b[d + 3] & 63) * 6;
        for (let i = 0; i < 12; i++) {
            const bits = b[d + 4 + i] & 63;
            const y = row + i;
            if (y >= CDG_HEIGHT) break;
            for (let j = 0; j < 6; j++) {
                const x = col + j;
                if (x >= CDG_WIDTH) break;
                const color = (bits >> (5 - j)) & 1 ? c1 : c0;
                const at = y * CDG_WIDTH + x;
                this.index[at] = xor ? this.index[at] ^ color : color;
            }
        }
    }

    private scroll(d: number, copy: boolean): void {
        const b = this.bytes;
        const fill = b[d] & 15;
        const h = (b[d + 1] & 0x30) >> 4;
        const v = (b[d + 2] & 0x30) >> 4;
        const dx = h === 1 ? 6 : h === 2 ? -6 : 0;
        const dy = v === 1 ? 12 : v === 2 ? -12 : 0;
        if (dx === 0 && dy === 0) return;
        const from = this.index.slice();
        for (let y = 0; y < CDG_HEIGHT; y++) {
            for (let x = 0; x < CDG_WIDTH; x++) {
                let sx = x - dx;
                let sy = y - dy;
                const outside = sx < 0 || sx >= CDG_WIDTH || sy < 0 || sy >= CDG_HEIGHT;
                if (outside) {
                    if (!copy) { this.index[y * CDG_WIDTH + x] = fill; continue; }
                    sx = (sx + CDG_WIDTH) % CDG_WIDTH;
                    sy = (sy + CDG_HEIGHT) % CDG_HEIGHT;
                }
                this.index[y * CDG_WIDTH + x] = from[sy * CDG_WIDTH + sx];
            }
        }
    }

    private palette(d: number, base: number): void {
        const b = this.bytes;
        for (let i = 0; i < 8; i++) {
            const word = ((b[d + i * 2] & 0x3f) << 6) | (b[d + i * 2 + 1] & 0x3f);
            const at = (base + i) * 3;
            this.clut[at] = ((word >> 8) & 15) * 17;
            this.clut[at + 1] = ((word >> 4) & 15) * 17;
            this.clut[at + 2] = (word & 15) * 17;
        }
    }

    /** The screen as RGBA into `out` (300 x 216 x 4 bytes). */
    paint(out: Uint8ClampedArray): void {
        for (let i = 0; i < this.index.length; i++) {
            const c = this.index[i] * 3;
            out[i * 4] = this.clut[c];
            out[i * 4 + 1] = this.clut[c + 1];
            out[i * 4 + 2] = this.clut[c + 2];
            out[i * 4 + 3] = 255;
        }
    }

    /** Packets that draw something: for telling a CD+G file from a file that is not one. */
    graphicsPackets(): number {
        let n = 0;
        for (let i = 0; i < this.packets; i++) if ((this.bytes[i * PACKET] & 0x3f) === 9) n++;
        return n;
    }
}
