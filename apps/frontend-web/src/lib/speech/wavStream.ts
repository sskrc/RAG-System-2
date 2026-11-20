/**
 * A WAV read as it arrives: the head is found however the bytes are cut, and what follows it comes out as
 * whole frames of 16 bit PCM, so a player can sound it before the rest is here
 * (ai-chat-move-back-c10 `audio-streaming-ui-2026-11-20.md`).
 *
 * The length fields of a reading of several pieces say `0xFFFFFFFF` (the length is not known when it
 * begins; the sound goes to the end of the stream). A length that is there is honoured: what follows the
 * sound (a trailing chunk) is not sound. Only 16 bit PCM of one or two channels is taken, as the server's
 * own look at the head (`services::speech::wav::head`).
 */

/** What the head says of the sound. */
export interface WavFormat {
    sampleRate: number;
    channels: number;
}

/** What one piece of the stream came to. */
export interface WavPush {
    /** Set on the push that found the head, and no other. */
    format: WavFormat | null;
    /** Whole frames of sound (little-endian 16 bit samples, the channels interleaved); may be empty. */
    frames: Uint8Array;
}

/** The longest a head is looked at; a stream that has not begun its sound by then is not a WAV. */
const HEAD_MAX_BYTES = 64 * 1024;

export class WavFormatError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'WavFormatError';
    }
}

const ascii = (bytes: Uint8Array, at: number): string => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
const le32 = (bytes: Uint8Array, at: number): number => (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;
const le16 = (bytes: Uint8Array, at: number): number => bytes[at] | (bytes[at + 1] << 8);

const joined = (a: Uint8Array, b: Uint8Array): Uint8Array => {
    if (a.length === 0) return b;
    const both = new Uint8Array(a.length + b.length);
    both.set(a, 0);
    both.set(b, a.length);
    return both;
};

export class WavStreamParser {
    private head: Uint8Array = new Uint8Array(0);
    private format: WavFormat | null = null;
    /** Bytes of sound still to come: infinite for a length that is not known. */
    private remaining = Number.POSITIVE_INFINITY;
    /** Bytes of a frame that was cut by the end of a piece. */
    private carry: Uint8Array = new Uint8Array(0);
    private state: 'head' | 'sound' = 'head';

    /** The head, once it has been read. */
    get found(): WavFormat | null {
        return this.format;
    }

    /** Takes the next bytes of the stream. Throws `WavFormatError` for what is not a WAV this takes. */
    push(piece: Uint8Array): WavPush {
        if (this.state === 'sound') return { format: null, frames: this.sound(piece) };
        this.head = joined(this.head, piece);
        const begun = this.findSound();
        if (!begun) {
            if (this.head.length > HEAD_MAX_BYTES) throw new WavFormatError('no sound in the head');
            return { format: null, frames: new Uint8Array(0) };
        }
        const rest = this.head.subarray(begun);
        this.head = new Uint8Array(0);
        this.state = 'sound';
        return { format: this.format, frames: this.sound(rest) };
    }

    /** Whether the stream ended in the middle of the head or of a frame (a reading that broke off). */
    get cut(): boolean {
        return this.state === 'head' || this.carry.length > 0;
    }

    /** Where the sound begins in the head so far, or null while more of it is needed. */
    private findSound(): number | null {
        const bytes = this.head;
        if (bytes.length >= 12 && (ascii(bytes, 0) !== 'RIFF' || ascii(bytes, 8) !== 'WAVE')) throw new WavFormatError('not a WAV');
        if (bytes.length < 12) return null;
        let at = 12;
        let tag = 0;
        let channels = 0;
        let rate = 0;
        let bits = 0;
        let seen = false;
        for (;;) {
            if (at + 8 > bytes.length) return null;
            const id = ascii(bytes, at);
            const size = le32(bytes, at + 4);
            const body = at + 8;
            if (id === 'fmt ') {
                if (size < 16) throw new WavFormatError('short format');
                if (body + 16 > bytes.length) return null;
                tag = le16(bytes, body);
                channels = le16(bytes, body + 2);
                rate = le32(bytes, body + 4);
                bits = le16(bytes, body + 14);
                seen = true;
            } else if (id === 'data') {
                if (!seen) throw new WavFormatError('the sound comes before its format');
                if (tag !== 1 || bits !== 16 || channels < 1 || channels > 2 || rate < 8_000 || rate > 96_000) throw new WavFormatError('not 16 bit PCM');
                this.format = { sampleRate: rate, channels };
                // A length that is not known (`0xFFFFFFFF`, or none) goes to the end of the stream.
                this.remaining = size === 0 || size === 0xffffffff ? Number.POSITIVE_INFINITY : size;
                return body;
            }
            at = body + size + (size & 1);
            if (at > HEAD_MAX_BYTES) throw new WavFormatError('no sound in the head');
        }
    }

    /** The whole frames of `piece` that are sound, carrying a cut one to the next piece. */
    private sound(piece: Uint8Array): Uint8Array {
        const format = this.format;
        if (!format || this.remaining <= 0) return new Uint8Array(0);
        const usable = piece.length > this.remaining ? piece.subarray(0, this.remaining) : piece;
        this.remaining -= usable.length;
        const bytes = joined(this.carry, usable);
        const frame = format.channels * 2;
        const whole = bytes.length - (bytes.length % frame);
        this.carry = bytes.slice(whole);
        return bytes.subarray(0, whole);
    }
}

/** The channels of `frames` (`WavPush.frames`) as the floats an audio buffer takes: -1 to 1. */
export const frameChannels = (frames: Uint8Array, channels: number): Float32Array[] => {
    const count = Math.floor(frames.length / (channels * 2));
    const out = Array.from({ length: channels }, () => new Float32Array(count));
    const view = new DataView(frames.buffer, frames.byteOffset, frames.byteLength);
    for (let frame = 0; frame < count; frame += 1) {
        for (let channel = 0; channel < channels; channel += 1) {
            out[channel][frame] = view.getInt16((frame * channels + channel) * 2, true) / 32768;
        }
    }
    return out;
};
