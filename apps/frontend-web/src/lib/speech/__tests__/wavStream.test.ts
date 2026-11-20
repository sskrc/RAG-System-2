import { describe, expect, it } from 'vitest';
import { frameChannels, WavFormatError, WavStreamParser } from '../wavStream';

/** A PCM WAV head: `channels` at `rate`, `dataSize` in its data chunk's length (`0xFFFFFFFF`: not known), `extra` chunks before `data`. */
const head = (channels: number, rate: number, dataSize: number, extra: Uint8Array = new Uint8Array(0), bits = 16, tag = 1): Uint8Array => {
    const bytes = new Uint8Array(44 + extra.length);
    const view = new DataView(bytes.buffer);
    bytes.set([...'RIFF'].map((c) => c.charCodeAt(0)), 0);
    view.setUint32(4, 0xffffffff, true);
    bytes.set([...'WAVEfmt '].map((c) => c.charCodeAt(0)), 8);
    view.setUint32(16, 16, true);
    view.setUint16(20, tag, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, bits, true);
    bytes.set(extra, 36);
    bytes.set([...'data'].map((c) => c.charCodeAt(0)), 36 + extra.length);
    view.setUint32(40 + extra.length, dataSize, true);
    return bytes;
};

const listChunk = (): Uint8Array => {
    const chunk = new Uint8Array(8 + 5 + 1); // an odd size, padded
    chunk.set([...'LIST'].map((c) => c.charCodeAt(0)), 0);
    new DataView(chunk.buffer).setUint32(4, 5, true);
    return chunk;
};

const samples = (count: number, from = 1): Uint8Array => {
    const bytes = new Uint8Array(count * 2);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < count; i += 1) view.setInt16(i * 2, from + i, true);
    return bytes;
};

const concat = (...parts: Uint8Array[]): Uint8Array => {
    const all = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let at = 0;
    for (const part of parts) {
        all.set(part, at);
        at += part.length;
    }
    return all;
};

/** The sound that comes out of `wav` pushed in pieces of `size` bytes, and the head that was found. */
const run = (wav: Uint8Array, size: number) => {
    const parser = new WavStreamParser();
    const sound: Uint8Array[] = [];
    let format = null as ReturnType<WavStreamParser['push']>['format'];
    let formats = 0;
    for (let at = 0; at < wav.length; at += size) {
        const pushed = parser.push(wav.slice(at, at + size));
        if (pushed.format) {
            format = pushed.format;
            formats += 1;
        }
        sound.push(pushed.frames.slice());
    }
    return { sound: concat(...sound), format, formats, parser };
};

describe('a WAV read as it arrives', () => {
    it('finds the head and the sound however the bytes are cut, down to one at a time', () => {
        const wav = concat(head(1, 24_000, 0xffffffff), samples(40));
        for (const size of [1, 2, 3, 5, 43, 44, 45, 1000]) {
            const { sound, format, formats, parser } = run(wav, size);
            expect(format, `size ${size}`).toEqual({ sampleRate: 24_000, channels: 1 });
            expect(formats).toBe(1);
            expect(Array.from(sound), `size ${size}`).toEqual(Array.from(samples(40)));
            expect(parser.cut).toBe(false);
        }
    });

    it('carries the half of a sample that a piece ends in to the next, for one or two channels', () => {
        const mono = concat(head(1, 16_000, 0xffffffff), samples(7));
        expect(Array.from(run(mono, 7).sound)).toEqual(Array.from(samples(7)));
        const stereo = concat(head(2, 44_100, 0xffffffff), samples(8));
        // Pieces of 7 bytes cut the 4 byte frames in the middle.
        const read = run(stereo, 7);
        expect(Array.from(read.sound)).toEqual(Array.from(samples(8)));
        expect(read.format).toEqual({ sampleRate: 44_100, channels: 2 });
        // The stream that ends inside a frame is cut.
        const cut = new WavStreamParser();
        cut.push(concat(head(2, 44_100, 0xffffffff), samples(4)).slice(0, 44 + 6));
        expect(cut.cut).toBe(true);
    });

    it('stops at a length that is there, so what follows the sound is not sound', () => {
        const wav = concat(head(1, 24_000, 20), samples(10), new Uint8Array([76, 73, 83, 84, 4, 0, 0, 0, 1, 2, 3, 4]));
        for (const size of [1, 7, 1000]) expect(Array.from(run(wav, size).sound), `size ${size}`).toEqual(Array.from(samples(10)));
        // A length of nothing is a stream whose length is not known.
        expect(Array.from(run(concat(head(1, 24_000, 0), samples(5)), 3).sound)).toEqual(Array.from(samples(5)));
    });

    it('skips the chunks between the format and the sound, an odd one padded', () => {
        const wav = concat(head(1, 24_000, 0xffffffff, listChunk()), samples(6));
        for (const size of [1, 9, 1000]) expect(Array.from(run(wav, size).sound), `size ${size}`).toEqual(Array.from(samples(6)));
    });

    it('refuses what is not a WAV of 16 bit PCM', () => {
        expect(() => new WavStreamParser().push(new TextEncoder().encode('ID3 and then some music bytes'))).toThrow(WavFormatError);
        expect(() => new WavStreamParser().push(head(1, 24_000, 0xffffffff, new Uint8Array(0), 24))).toThrow('not 16 bit PCM');
        expect(() => new WavStreamParser().push(head(1, 24_000, 0xffffffff, new Uint8Array(0), 16, 3))).toThrow('not 16 bit PCM');
        expect(() => new WavStreamParser().push(head(6, 24_000, 0xffffffff))).toThrow('not 16 bit PCM');
        expect(() => new WavStreamParser().push(head(1, 1_000, 0xffffffff))).toThrow('not 16 bit PCM');
    });

    it('says a stream that ended in the head was cut', () => {
        const parser = new WavStreamParser();
        parser.push(head(1, 24_000, 0xffffffff).slice(0, 30));
        expect(parser.found).toBeNull();
        expect(parser.cut).toBe(true);
    });

    it('turns the frames into the floats of each channel', () => {
        const frames = new Uint8Array(8);
        const view = new DataView(frames.buffer);
        [16384, -32768, 0, 32767].forEach((value, i) => view.setInt16(i * 2, value, true));
        const [left, right] = frameChannels(frames, 2);
        expect(Array.from(left)).toEqual([0.5, 0]);
        expect(right[0]).toBe(-1);
        expect(right[1]).toBeCloseTo(32767 / 32768);
        expect(frameChannels(new Uint8Array(0), 1)[0]).toHaveLength(0);
    });
});
