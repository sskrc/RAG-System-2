/* The queue the AudioWorklet plays from (fm.worklet.ts is a thin shell around it; it is a
   class of its own so that vitest can run the arithmetic, which is where the timing is).

   Blocks arrive from the Worker, each with an epoch and the song frame it starts at. The
   queue plays them in order and says, in events, what the page needs to keep its clock:

   - 'anchor': it began (or began again) at song frame F at context time T. The page puts
     its PlaybackAnchor there. This is the only moment the clock is tied to the sound; between
     two anchors the clock runs by itself.
   - 'starved': the queue ran dry at F. The sound stops, so the page's clock must stop with it
     (an anchor of rate 0) until the next 'anchor'.
   - 'consumed': a block has been played to its end: the Worker's flow control.
   - 'ended': the last frame of the song has been played.

   Epochs only go up. A block of an older epoch is dropped; a block of a newer one means the
   page has sought, so what is queued is thrown away and the new epoch begins. The page's
   'flush' says the same earlier, so that the sound stops at once instead of when the first
   block of the new epoch arrives. Whichever of the two reaches the queue first, the result is
   the same. */

import type { PcmMessage } from './engine-protocol';

export interface QueuedBlock {
    epoch: number;
    startFrame: number;
    frames: number;
    /** Interleaved stereo int16; null for the end marker. */
    pcm: Int16Array | null;
}

export type PullEvent =
    | { type: 'anchor'; epoch: number; songFrame: number; ctxTime: number }
    | { type: 'starved'; epoch: number; songFrame: number; ctxTime: number }
    | { type: 'consumed'; epoch: number; songFrame: number }
    | { type: 'ended'; epoch: number; songFrame: number; ctxTime: number };

export interface QueueStats {
    epoch: number;
    songFrame: number | null;
    queuedFrames: number;
    underruns: number;
    gaps: number;
    played: number;
    peak: number;
}

export class PcmQueue {
    #epoch = 0;
    #blocks: QueuedBlock[] = [];
    /** Frames of the first block already played. */
    #offset = 0;
    #playing = false;
    /** The song frame the next sample played is, when known (after the first block of an epoch). */
    #next: number | null = null;
    /** The next sample played is where the clock is tied again. */
    #needAnchor = true;
    #starving = true;
    #ended = false;
    #queued = 0;
    #underruns = 0;
    #gaps = 0;
    #played = 0;
    #peak = 0;

    get epoch(): number {
        return this.#epoch;
    }

    setPlaying(playing: boolean): void {
        if (playing === this.#playing) return;
        this.#playing = playing;
        // what is played next is a new start of the clock, whatever stopped it
        if (playing) this.#needAnchor = true;
    }

    /** Begins `epoch`: what is queued goes. Nothing happens when the queue is already at that epoch or past it
        (a block of the epoch got here first, and it is what the flush was for). */
    flush(epoch: number): void {
        if (epoch <= this.#epoch) return;
        this.#epoch = epoch;
        this.#blocks = [];
        this.#offset = 0;
        this.#queued = 0;
        this.#next = null;
        this.#needAnchor = true;
        this.#starving = true;
        this.#ended = false;
    }

    push(message: PcmMessage): void {
        if (message.epoch < this.#epoch) return;
        if (message.epoch > this.#epoch) this.flush(message.epoch);
        if (this.#ended) return;
        if (message.type === 'end') {
            this.#blocks.push({ epoch: message.epoch, startFrame: message.startFrame, frames: 0, pcm: null });
            return;
        }
        this.#blocks.push({ epoch: message.epoch, startFrame: message.startFrame, frames: message.frames, pcm: new Int16Array(message.pcm) });
        this.#queued += message.frames;
    }

    /** The song frame the sound is at: where the next sample would come from. Null when it is not known: nothing of this
        epoch has been queued yet (after a seek, until its first block). */
    songFrame(): number | null {
        const head = this.#blocks[0];
        if (head) return head.startFrame + this.#offset;
        return this.#next;
    }

    get queuedFrames(): number {
        return this.#queued - this.#offset;
    }

    get underruns(): number {
        return this.#underruns;
    }

    get gaps(): number {
        return this.#gaps;
    }

    get played(): number {
        return this.#played;
    }

    get peak(): number {
        return this.#peak;
    }

    stats(): QueueStats {
        return {
            epoch: this.#epoch, songFrame: this.songFrame(), queuedFrames: this.queuedFrames,
            underruns: this.#underruns, gaps: this.#gaps, played: this.#played, peak: this.#peak,
        };
    }

    /** What this quantum has to tell: one array for all of them, emptied at the start of each. */
    readonly #events: PullEvent[] = [];

    #emit(event: PullEvent): void {
        this.#events.push(event);
    }

    /**
     * Fills `left` and `right` (one render quantum). `ctxFrame` is the context frame of the first
     * sample and `sampleRate` the context's. Returns the events of this quantum: **one array that the next
     * call empties and fills again** (a call that has no event allocates nothing; an event is an object of its
     * own, and there are a dozen a second). Copy what has to be kept.
     */
    pull(left: Float32Array, right: Float32Array, ctxFrame: number, sampleRate: number): readonly PullEvent[] {
        const n = left.length;
        this.#events.length = 0;
        let i = 0;
        if (this.#playing) {
            while (i < n) {
                const head = this.#blocks[0];
                if (!head) break;
                if (head.pcm === null) {
                    // the end marker: the last frame has been played
                    this.#blocks.shift();
                    this.#ended = true;
                    this.#emit({ type: 'ended', epoch: this.#epoch, songFrame: head.startFrame, ctxTime: (ctxFrame + i) / sampleRate });
                    break;
                }
                const at = head.startFrame + this.#offset;
                if (this.#next !== null && at !== this.#next) this.#gaps++;
                if (this.#needAnchor) {
                    this.#needAnchor = false;
                    this.#starving = false;
                    this.#emit({ type: 'anchor', epoch: this.#epoch, songFrame: at, ctxTime: (ctxFrame + i) / sampleRate });
                }
                const count = Math.min(n - i, head.frames - this.#offset);
                const pcm = head.pcm;
                let from = this.#offset * 2;
                for (let k = 0; k < count; k++) {
                    const l = pcm[from++] / 32768;
                    const r = pcm[from++] / 32768;
                    left[i + k] = l;
                    right[i + k] = r;
                    const peak = Math.max(Math.abs(l), Math.abs(r));
                    if (peak > this.#peak) this.#peak = peak;
                }
                i += count;
                this.#offset += count;
                this.#played += count;
                this.#next = head.startFrame + this.#offset;
                if (this.#offset >= head.frames) {
                    this.#blocks.shift();
                    this.#queued -= head.frames;
                    this.#offset = 0;
                    this.#emit({ type: 'consumed', epoch: this.#epoch, songFrame: head.startFrame + head.frames });
                }
            }
            if (i < n && !this.#ended && !this.#starving) {
                // dry in the middle of a song: the sound stops where it is, the clock with it
                this.#starving = true;
                this.#needAnchor = true;
                this.#underruns++;
                this.#emit({ type: 'starved', epoch: this.#epoch, songFrame: this.#next ?? 0, ctxTime: (ctxFrame + i) / sampleRate });
            }
        }
        if (i < n) {
            left.fill(0, i);
            right.fill(0, i);
        }
        return this.#events;
    }
}
