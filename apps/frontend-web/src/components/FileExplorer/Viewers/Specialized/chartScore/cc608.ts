/**
 * CEA-608 (EIA-608) line-21 captions as SCC and MCC carry them: byte pairs with odd parity.
 * Control codes (they are sent twice), preamble addresses (rows), mid-row codes and the two
 * character sets are read; pop-on captions appear at "end of caption", roll-up and paint-on ones
 * are cut into a cue at each carriage return and each erase. Colour, italics and position are dropped.
 */

import type { Cue } from './captions';

const BASIC: Record<number, string> = {
    0x2a: 'á', 0x5c: 'é', 0x5e: 'í', 0x5f: 'ó', 0x60: 'ú', 0x7b: 'ç', 0x7c: '÷', 0x7d: 'Ñ', 0x7e: 'ñ', 0x7f: '█',
};
const SPECIAL = '®°½¿™¢£♪à èâêîôû';
const EXT_A = 'ÁÉÓÚÜü‘¡*’—©℠•“”ÀÂÇÈÊËëÎÏïÔÙùÛ«»';
const EXT_B = 'ÃãÍÌìÒòÕõ{}\\^_|~ÄäÖöß¥¤|ÅåØø┌┐└┘';

export class Cc608 {
    readonly cues: Cue[] = [];
    private mode: 'pop' | 'roll' = 'pop';
    private shown: string[] = [];
    private hidden: string[] = [];
    private shownSince = 0;
    private lastControl = -1;
    private lastTime = 0;

    private target(): string[] {
        return this.mode === 'pop' ? this.hidden : this.shown;
    }

    private newLine(): void {
        const lines = this.target();
        if (lines.length === 0 || lines[lines.length - 1] !== '') lines.push('');
        while (lines.length > 15) lines.shift();
    }

    private put(text: string, t: number): void {
        const lines = this.target();
        if (lines.length === 0) lines.push('');
        if (this.mode !== 'pop' && this.shown.every(l => l === '')) this.shownSince = t;
        lines[lines.length - 1] += text;
    }

    private flush(t: number): void {
        const text = this.shown.map(l => l.trim()).filter(Boolean).join('\n');
        if (text && t > this.shownSince) this.cues.push({ start: this.shownSince, end: t, text });
    }

    /** Feed one byte pair read at `t` seconds. */
    pair(t: number, a: number, b: number): void {
        const b1 = a & 0x7f;
        const b2 = b & 0x7f;
        this.lastTime = t;
        if (b1 === 0 && b2 === 0) return;
        if (b1 >= 0x10 && b1 <= 0x1f) {
            const code = (b1 << 8) | b2;
            if (code === this.lastControl) { this.lastControl = -1; return; }
            this.lastControl = code;
            this.control(t, b1 & 0x17, b2);
            return;
        }
        this.lastControl = -1;
        for (const c of [b1, b2]) {
            if (c < 0x20) continue;
            this.put(BASIC[c] ?? String.fromCharCode(c), t);
        }
    }

    private control(t: number, b1: number, b2: number): void {
        if (b1 === 0x14 && b2 >= 0x20 && b2 <= 0x2f) {
            switch (b2) {
                case 0x20: this.mode = 'pop'; break;
                case 0x25: case 0x26: case 0x27:
                    if (this.mode !== 'roll') { this.flush(t); this.shown = []; }
                    this.mode = 'roll';
                    break;
                case 0x29: this.mode = 'roll'; break;
                case 0x21: {
                    const lines = this.target();
                    if (lines.length) lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1);
                    break;
                }
                case 0x2c: this.flush(t); this.shown = []; break;
                case 0x2d:
                    if (this.mode === 'roll') {
                        this.flush(t);
                        this.shownSince = t;
                        this.newLine();
                        while (this.shown.length > 4) this.shown.shift();
                    }
                    break;
                case 0x2e: this.hidden = []; break;
                case 0x2f:
                    this.flush(t);
                    this.shown = this.hidden;
                    this.hidden = [];
                    this.shownSince = t;
                    break;
                default: break;
            }
            return;
        }
        if (b1 === 0x11 && b2 >= 0x20 && b2 <= 0x2f) { this.put(' ', t); return; }
        if (b1 === 0x11 && b2 >= 0x30 && b2 <= 0x3f) { this.put(SPECIAL[b2 - 0x30], t); return; }
        if ((b1 === 0x12 || b1 === 0x13) && b2 >= 0x20 && b2 <= 0x3f) {
            const lines = this.target();
            if (lines.length) lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1);
            this.put((b1 === 0x12 ? EXT_A : EXT_B)[b2 - 0x20], t);
            return;
        }
        if (b2 >= 0x40) this.newLine();
    }

    /** Close the caption still on screen. */
    finish(): Cue[] {
        this.flush(this.lastTime + 2);
        return this.cues;
    }
}
