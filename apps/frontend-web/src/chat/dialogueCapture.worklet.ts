/* The AudioWorklet of the dialogue's microphone: cuts what the context hears (24,000 Hz, mono) into
   frames of exactly 3,200 samples as PCM16 (dialogueFrames.ts holds all of the logic) and posts each
   to the page, which sends it. Loaded as a module of its own (`?worker&url`, like fm.worklet.ts), from
   the app's own origin, so the page's `script-src 'self'` allows it. */

import { FrameChopper } from './dialogueFrames';

// The Worklet scope's globals, which lib.dom does not have.
declare abstract class AudioWorkletProcessor {
    readonly port: MessagePort;
    constructor();
    abstract process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

/** What a render quantum is when no input is connected: silence of this length keeps the cadence. */
const QUANTUM = 128;

class DialogueCaptureProcessor extends AudioWorkletProcessor {
    readonly #chopper = new FrameChopper();

    process(inputs: Float32Array[][]): boolean {
        const input = inputs[0]?.[0] ?? new Float32Array(QUANTUM);
        for (const frame of this.#chopper.push(input)) this.port.postMessage(frame, [frame]);
        return true;
    }
}

registerProcessor('dialogue-capture', DialogueCaptureProcessor);
