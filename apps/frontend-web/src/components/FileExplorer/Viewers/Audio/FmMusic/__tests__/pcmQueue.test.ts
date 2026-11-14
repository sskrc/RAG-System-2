import { describe, expect, it } from 'vitest';
import { PcmQueue, type PullEvent } from '../pcmQueue';
import type { PcmMessage } from '../engine-protocol';

const RATE = 48000;
const QUANTUM = 128;

/** A block of `frames` frames whose first sample is `startFrame` (so a sample says where it came from). */
function block(epoch: number, startFrame: number, frames: number): PcmMessage {
    const pcm = new Int16Array(frames * 2);
    for (let i = 0; i < frames; i++) {
        pcm[i * 2] = (startFrame + i) % 30000;
        pcm[i * 2 + 1] = -((startFrame + i) % 30000);
    }
    return { type: 'pcm', epoch, startFrame, frames, pcm: pcm.buffer };
}

/** Plays `quanta` render quanta from context frame `from`; returns the events with the quantum they came in. */
function run(queue: PcmQueue, from: number, quanta: number): { events: (PullEvent & { quantum: number })[]; left: Float32Array; next: number } {
    const events: (PullEvent & { quantum: number })[] = [];
    const left = new Float32Array(quanta * QUANTUM);
    for (let q = 0; q < quanta; q++) {
        const l = new Float32Array(QUANTUM);
        const r = new Float32Array(QUANTUM);
        const got = queue.pull(l, r, from + q * QUANTUM, RATE);
        left.set(l, q * QUANTUM);
        // the queue hands out one array it reuses: what is kept is copied
        for (const event of got) events.push({ ...event, quantum: q });
    }
    return { events, left, next: from + quanta * QUANTUM };
}

describe('PcmQueue', () => {
    it('is silent until it is told to play, and keeps what it was given', () => {
        const queue = new PcmQueue();
        queue.flush(1);
        queue.push(block(1, 0, 1024));
        const { events, left } = run(queue, 0, 4);
        expect(events).toEqual([]);
        expect(left.every((v) => v === 0)).toBe(true);
        expect(queue.stats().queuedFrames).toBe(1024);
    });

    it('anchors at the exact song frame and context time of its first sample, then plays the PCM in order', () => {
        const queue = new PcmQueue();
        queue.flush(1);
        queue.push(block(1, 5000, 1024));
        queue.setPlaying(true);
        // the first quantum begins at context frame 960: the block is there from its first sample
        const { events, left } = run(queue, 960, 2);
        expect(events[0]).toEqual({ type: 'anchor', epoch: 1, songFrame: 5000, ctxTime: 960 / RATE, quantum: 0 });
        expect(left[0]).toBeCloseTo(5000 / 32768, 9);
        expect(left[255]).toBeCloseTo((5000 + 255) / 32768, 9);
    });

    it('a block that arrives in the middle of a quantum anchors at the sample it starts at', () => {
        const queue = new PcmQueue();
        queue.flush(1);
        queue.setPlaying(true);
        run(queue, 0, 1); // dry, nothing yet: not a starve (nothing had played)
        queue.push(block(1, 700, 40));
        const { events } = run(queue, 128, 1);
        expect(events[0]).toMatchObject({ type: 'anchor', songFrame: 700, ctxTime: 128 / RATE });
    });

    it('plays blocks that follow each other with no gap, no underrun and one anchor', () => {
        const queue = new PcmQueue();
        queue.flush(1);
        for (let i = 0; i < 6; i++) queue.push(block(1, i * 4096, 4096));
        queue.setPlaying(true);
        const { events } = run(queue, 0, (6 * 4096) / QUANTUM);
        expect(events.filter((e) => e.type === 'anchor')).toHaveLength(1);
        const consumed = events.filter((e) => e.type === 'consumed');
        expect(consumed.map((e) => (e as { songFrame: number }).songFrame)).toEqual([4096, 8192, 12288, 16384, 20480, 24576]);
        expect(queue.stats()).toMatchObject({ gaps: 0, underruns: 0, played: 6 * 4096, queuedFrames: 0 });
        // and no sample was dropped or repeated
        const stats = queue.stats();
        expect(stats.songFrame).toBe(6 * 4096);
    });

    it('counts a gap between blocks of the same epoch (a block is missing)', () => {
        const queue = new PcmQueue();
        queue.flush(1);
        queue.push(block(1, 0, 256));
        queue.push(block(1, 512, 256)); // 256 .. 511 never came
        queue.setPlaying(true);
        run(queue, 0, 4);
        expect(queue.stats().gaps).toBe(1);
    });

    it('stops the sound and says where when the queue runs dry, and anchors again when data returns', () => {
        const queue = new PcmQueue();
        queue.flush(1);
        queue.push(block(1, 0, 200)); // ends in the middle of a quantum
        queue.setPlaying(true);
        const first = run(queue, 0, 3);
        expect(first.events.map((e) => e.type)).toEqual(['anchor', 'consumed', 'starved']);
        expect(first.events[2]).toMatchObject({ type: 'starved', songFrame: 200, ctxTime: 200 / RATE, quantum: 1 });
        // dry for a while: silence, one underrun, no more events
        const dry = run(queue, first.next, 5);
        expect(dry.events).toEqual([]);
        expect(dry.left.every((v) => v === 0)).toBe(true);
        queue.push(block(1, 200, 256));
        const again = run(queue, dry.next, 1);
        expect(again.events[0]).toMatchObject({ type: 'anchor', songFrame: 200, ctxTime: dry.next / RATE });
        expect(queue.stats()).toMatchObject({ underruns: 1, gaps: 0 });
    });

    it('drops a block of an older epoch, and a newer epoch flushes what is queued', () => {
        const queue = new PcmQueue();
        queue.flush(2);
        queue.push(block(1, 0, 256)); // stale
        queue.push(block(2, 1000, 256));
        expect(queue.stats().queuedFrames).toBe(256);
        queue.push(block(3, 9000, 256)); // the page has sought: epoch 2's block is no longer wanted
        queue.setPlaying(true);
        const { events, left } = run(queue, 0, 2);
        expect(events[0]).toMatchObject({ type: 'anchor', epoch: 3, songFrame: 9000 });
        expect(left[0]).toBeCloseTo(9000 / 32768, 9);
        expect(queue.epoch).toBe(3);
    });

    it('a flush that arrives after the first block of its epoch does not throw that block away', () => {
        // The page's 'flush' and the Worker's blocks travel by two channels: either may be first.
        const queue = new PcmQueue();
        queue.push(block(4, 100, 256));
        queue.flush(4);
        queue.setPlaying(true);
        const { events } = run(queue, 0, 1);
        expect(events[0]).toMatchObject({ type: 'anchor', epoch: 4, songFrame: 100 });
    });

    it('a flush for an older epoch changes nothing', () => {
        const queue = new PcmQueue();
        queue.flush(5);
        queue.push(block(5, 0, 256));
        queue.flush(3);
        expect(queue.epoch).toBe(5);
        expect(queue.stats().queuedFrames).toBe(256);
    });

    it('reports the end once the last frame is played, and does not call the quiet after it a starve', () => {
        const queue = new PcmQueue();
        queue.flush(1);
        queue.push(block(1, 0, 200));
        queue.push({ type: 'end', epoch: 1, startFrame: 200 });
        queue.setPlaying(true);
        const { events } = run(queue, 0, 6);
        expect(events.map((e) => e.type)).toEqual(['anchor', 'consumed', 'ended']);
        expect(events[2]).toMatchObject({ songFrame: 200, ctxTime: 200 / RATE });
        expect(queue.stats().underruns).toBe(0);
    });

    it('pausing holds the frame, and playing again anchors there', () => {
        const queue = new PcmQueue();
        queue.flush(1);
        queue.push(block(1, 0, 1024));
        queue.setPlaying(true);
        run(queue, 0, 2);
        queue.setPlaying(false);
        expect(queue.songFrame()).toBe(256);
        const held = run(queue, 256, 3);
        expect(held.events).toEqual([]);
        expect(held.left.every((v) => v === 0)).toBe(true);
        queue.setPlaying(true);
        const resumed = run(queue, 5000, 1);
        expect(resumed.events[0]).toMatchObject({ type: 'anchor', songFrame: 256, ctxTime: 5000 / RATE });
        expect(queue.stats().gaps).toBe(0);
    });

    it('measures the peak of what it played', () => {
        const queue = new PcmQueue();
        queue.flush(1);
        queue.push(block(1, 16384, 128));
        queue.setPlaying(true);
        run(queue, 0, 1);
        expect(queue.stats().peak).toBeCloseTo((16384 + 127) / 32768, 9);
    });

    it('does not know where the song is before the first block of an epoch (null, not frame 0)', () => {
        const queue = new PcmQueue();
        expect(queue.songFrame()).toBeNull();
        queue.flush(3);
        expect(queue.songFrame()).toBeNull();
        expect(queue.stats().songFrame).toBeNull();
        queue.push(block(3, 4096, 256));
        expect(queue.songFrame()).toBe(4096);
        run(queue, 0, 1); // not playing: nothing is consumed
        queue.setPlaying(true);
        run(queue, 0, 3); // 256 frames played and the queue is dry: it knows where it stopped
        expect(queue.songFrame()).toBe(4096 + 256);
        queue.flush(4); // a seek: the place is not known again until a block comes
        expect(queue.songFrame()).toBeNull();
    });

    it('hands out one array for the events of every quantum, and no new one: nothing is allocated for a quantum that has none', () => {
        const queue = new PcmQueue();
        queue.flush(1);
        queue.push(block(1, 0, 1024));
        queue.setPlaying(true);
        const l = new Float32Array(QUANTUM);
        const r = new Float32Array(QUANTUM);
        const first = queue.pull(l, r, 0, RATE); // the anchor
        expect(first).toHaveLength(1);
        const second = queue.pull(l, r, QUANTUM, RATE);
        expect(second).toBe(first);
        expect(second).toHaveLength(0);
    });
});
