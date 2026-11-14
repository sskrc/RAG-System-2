/* The AudioWorklet of the FM player: plays the PCM the Worker sends and tells the page where
   it is. All of the logic is in pcmQueue.ts; this file is the shell the Worklet scope needs.

   It is loaded with `audioWorklet.addModule(url)` as a module of its own (Vite builds it as
   a worker chunk, `?worker&url`; fmRuntime.ts), from the app's own origin, so the page's
   `script-src 'self'` allows it (docs/fm-audio.md, "CSP の実測"). */

import { PcmQueue, type PullEvent } from './pcmQueue';
import type { ConsumedMessage, PcmMessage, WorkletEvent, WorkletRequest } from './engine-protocol';

// The Worklet scope's globals, which lib.dom does not have.
declare const sampleRate: number;
declare const currentFrame: number;
declare abstract class AudioWorkletProcessor {
    readonly port: MessagePort;
    constructor();
    abstract process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

/** A 'stat' goes to the page about this often (context seconds). */
const STAT_EVERY_SEC = 0.1;

class FmPcmProcessor extends AudioWorkletProcessor {
    readonly #queue = new PcmQueue();
    #channel: MessagePort | null = null;
    #lastStat = 0;

    constructor() {
        super();
        this.port.onmessage = (event: MessageEvent<WorkletRequest>) => this.#onRequest(event.data);
    }

    #onRequest(request: WorkletRequest): void {
        switch (request.type) {
            case 'port':
                this.#channel?.close();
                this.#channel = request.port;
                this.#channel.onmessage = (event: MessageEvent<PcmMessage>) => this.#queue.push(event.data);
                break;
            case 'play':
                this.#queue.setPlaying(true);
                break;
            case 'pause': {
                this.#queue.setPlaying(false);
                this.#send({ type: 'paused', epoch: this.#queue.epoch, songFrame: this.#queue.songFrame(), ctxTime: currentFrame / sampleRate });
                break;
            }
            case 'flush':
                this.#queue.flush(request.epoch);
                break;
        }
    }

    #send(event: WorkletEvent): void {
        this.port.postMessage(event);
    }

    #report(event: Readonly<PullEvent>): void {
        if (event.type === 'consumed') {
            const message: ConsumedMessage = { type: 'consumed', epoch: event.epoch, frame: event.songFrame };
            this.#channel?.postMessage(message);
        } else {
            this.#send(event);
        }
    }

    process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
        const channels = outputs[0];
        const left = channels[0];
        const right = channels[1] ?? channels[0];
        const events = this.#queue.pull(left, right, currentFrame, sampleRate);
        for (let i = 0; i < events.length; i++) this.#report(events[i]);
        const now = currentFrame / sampleRate;
        if (now - this.#lastStat >= STAT_EVERY_SEC) {
            this.#lastStat = now;
            const queue = this.#queue;
            // one object, made from the queue's counters (not stats(): that would make a second one, ten times a second)
            this.#send({ type: 'stat', epoch: queue.epoch, songFrame: queue.songFrame(), queuedFrames: queue.queuedFrames, underruns: queue.underruns, gaps: queue.gaps, played: queue.played, peak: queue.peak });
        }
        return true;
    }
}

registerProcessor('fm-pcm', FmPcmProcessor);
