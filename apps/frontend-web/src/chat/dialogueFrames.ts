/**
 * The frames of the dialogue's voice (voice-call-dialogue-2026-11-21.md): the wire's audio is PCM16
 * little-endian, mono, 24,000 Hz, and one message is exactly one frame of 3,200 samples (6,400 bytes),
 * both ways. Only the page cuts the microphone into frames (the server checks the length and refuses
 * any other, it never pads or cuts), so this is the cutting. Pure: the capture worklet
 * (`dialogueCapture.worklet.ts`) holds a `FrameChopper`, and the tests feed it chunks of any size.
 */

export const DIALOGUE_SAMPLE_RATE = 24_000;
export const FRAME_SAMPLES = 3_200;
export const FRAME_BYTES = FRAME_SAMPLES * 2;

/** One sample of the browser's float audio (-1 to 1) as a 16-bit integer; past the range it is clipped. */
export const floatToPcm16 = (sample: number): number => {
    if (!(sample === sample)) return 0;
    const clipped = Math.max(-1, Math.min(1, sample));
    return Math.round(clipped < 0 ? clipped * 0x8000 : clipped * 0x7fff);
};

/** A frame of the model's voice as the floats Web Audio plays. */
export const pcm16ToFloat = (frame: ArrayBuffer): Float32Array => {
    const view = new DataView(frame);
    const out = new Float32Array(Math.floor(frame.byteLength / 2));
    for (let index = 0; index < out.length; index += 1) {
        const sample = view.getInt16(index * 2, true);
        out[index] = sample < 0 ? sample / 0x8000 : sample / 0x7fff;
    }
    return out;
};

/** Cuts a stream of samples, in chunks of any length, into exact frames. */
export class FrameChopper {
    readonly #frame = new Int16Array(FRAME_SAMPLES);
    #filled = 0;

    /** The frames the chunk completed (zero or more), each a fresh `ArrayBuffer` of `FRAME_BYTES`. */
    push(chunk: Float32Array): ArrayBuffer[] {
        const frames: ArrayBuffer[] = [];
        for (let index = 0; index < chunk.length; index += 1) {
            this.#frame[this.#filled] = floatToPcm16(chunk[index] ?? 0);
            this.#filled += 1;
            if (this.#filled === FRAME_SAMPLES) {
                const out = new ArrayBuffer(FRAME_BYTES);
                const view = new DataView(out);
                for (let at = 0; at < FRAME_SAMPLES; at += 1) view.setInt16(at * 2, this.#frame[at] ?? 0, true);
                frames.push(out);
                this.#filled = 0;
            }
        }
        return frames;
    }

    /** Samples held for the next frame. */
    get pending(): number {
        return this.#filled;
    }
}
