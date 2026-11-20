import { describe, expect, it } from 'vitest';
import { createPcmStreaming, type OutputBuffer, type OutputContext, type OutputSource } from '../pcmStream';
import { SpeechError } from '../speechError';

const header = (rate: number, channels = 1): Uint8Array => {
    const bytes = new Uint8Array(44);
    const view = new DataView(bytes.buffer);
    bytes.set([...'RIFF'].map((c) => c.charCodeAt(0)), 0);
    view.setUint32(4, 0xffffffff, true);
    bytes.set([...'WAVEfmt '].map((c) => c.charCodeAt(0)), 8);
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    bytes.set([...'data'].map((c) => c.charCodeAt(0)), 36);
    view.setUint32(40, 0xffffffff, true);
    return bytes;
};

/** `seconds` of a rising ramp at `rate`, as 16 bit mono bytes. */
const sound = (seconds: number, rate: number): Uint8Array => {
    const count = Math.round(seconds * rate);
    const bytes = new Uint8Array(count * 2);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < count; i += 1) view.setInt16(i * 2, Math.min(32767, i), true);
    return bytes;
};

class FakeSource implements OutputSource {
    buffer: OutputBuffer | null = null;
    onended: (() => void) | null = null;
    startedAt: number | null = null;
    stopped = false;
    connect = () => undefined;
    start = (when = 0) => {
        this.startedAt = when;
    };
    stop = () => {
        this.stopped = true;
    };
    finish = () => this.onended?.();
}

class FakeContext implements OutputContext {
    currentTime = 10;
    destination = {};
    resumed = 0;
    readonly sources: FakeSource[] = [];
    resume = () => {
        this.resumed += 1;
        return Promise.resolve();
    };
    createBuffer = (channels: number, length: number, sampleRate: number) => {
        const data = Array.from({ length: channels }, () => new Float32Array(length));
        return Object.assign({ getChannelData: (channel: number) => data[channel] }, { length, sampleRate, channels });
    };
    createBufferSource = () => {
        const source = new FakeSource();
        this.sources.push(source);
        return source;
    };
}

/** A body whose pieces the test hands out. */
const body = () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
    return { stream, push: (piece: Uint8Array) => controller.enqueue(piece), end: () => controller.close(), fail: (error: unknown) => controller.error(error) };
};

const settle = async () => {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
};

describe('a reading played as it arrives', () => {
    it('schedules the sound as it comes, one buffer after the other on the output clock, and ends when the last has played', async () => {
        const ctx = new FakeContext();
        const piece = body();
        const streaming = createPcmStreaming(async () => piece.stream, () => ctx);
        expect(streaming.ready()).toBe(true);
        expect(ctx.resumed).toBe(1);
        const heard = streaming.begin('a', 'v', 1, new AbortController().signal);
        let started = false;
        let ended = false;
        void heard.started.then(() => { started = true; });
        void heard.ended.then(() => { ended = true; });

        // The head and a little sound: not enough to begin with (a first piece is not played in crumbs).
        piece.push(header(10_000));
        piece.push(sound(0.05, 10_000));
        await settle();
        expect(started).toBe(false);
        // Enough: the first buffer is scheduled, before the rest of the sound has come.
        piece.push(sound(0.2, 10_000));
        await settle();
        expect(started).toBe(true);
        expect(ctx.sources).toHaveLength(1);
        expect(ctx.sources[0].startedAt).toBeCloseTo(10.06);
        // More sound follows it at the moment the first ends: no gap.
        piece.push(sound(0.3, 10_000));
        await settle();
        expect(ctx.sources).toHaveLength(2);
        expect(ctx.sources[1].startedAt).toBeCloseTo(10.06 + 0.25);
        piece.end();
        await heard.received;
        expect(ended).toBe(false);
        ctx.sources.forEach((source) => source.finish());
        await heard.ended;
        expect(ended).toBe(true);
    });

    it('carries a half sample from one network piece to the next and plays the same sound', async () => {
        const ctx = new FakeContext();
        const piece = body();
        const heard = createPcmStreaming(async () => piece.stream, () => ctx);
        const streaming = heard;
        streaming.ready();
        const played = streaming.begin('a', 'v', 1, new AbortController().signal);
        const whole = sound(0.4, 10_000);
        piece.push(header(10_000));
        for (let at = 0; at < whole.length; at += 777) piece.push(whole.slice(at, at + 777));
        piece.end();
        await played.received;
        ctx.sources.forEach((source) => source.finish());
        await played.ended;
        const frames = ctx.sources.reduce((total, source) => total + (source.buffer as unknown as { length: number }).length, 0);
        expect(frames).toBe(4_000);
        // The ramp is whole: the first sample of each buffer follows the last of the one before it.
        let expected = 0;
        for (const source of ctx.sources) {
            const data = source.buffer!.getChannelData(0);
            expect(Math.round(data[0] * 32768)).toBe(expected);
            expected += data.length;
        }
    });

    it('follows the piece before it on the same clock, and begins nothing without a context', async () => {
        const ctx = new FakeContext();
        const first = body();
        const second = body();
        const bodies = [first, second];
        const streaming = createPcmStreaming(async () => bodies.shift()!.stream, () => ctx);
        streaming.ready();
        const one = streaming.begin('a', 'v', 1, new AbortController().signal);
        first.push(header(10_000));
        first.push(sound(0.5, 10_000));
        first.end();
        await one.received;
        const two = streaming.begin('b', 'v', 1, new AbortController().signal);
        second.push(header(10_000));
        second.push(sound(0.5, 10_000));
        second.end();
        await two.received;
        const starts = ctx.sources.map((source) => source.startedAt!);
        expect(starts).toHaveLength(2);
        expect(starts[1]).toBeCloseTo(starts[0] + 0.5);
        expect(createPcmStreaming(async () => first.stream, () => null).ready()).toBe(false);
    });

    it('says a reading that is no sound, or that broke off, failed; and a stop says nothing', async () => {
        const ctx = new FakeContext();
        const open = (piece: ReturnType<typeof body>) => {
            const streaming = createPcmStreaming(async () => piece.stream, () => ctx);
            streaming.ready();
            const controller = new AbortController();
            const heard = streaming.begin('a', 'v', 1, controller.signal);
            heard.received.catch(() => undefined);
            return { heard, controller };
        };
        const notWav = body();
        const bad = open(notWav);
        notWav.push(new TextEncoder().encode('ID3 and then some bytes of music, long enough to be a head'));
        await expect(bad.heard.received).rejects.toMatchObject({ failure: 'failed' });
        await expect(bad.heard.received).rejects.toBeInstanceOf(SpeechError);

        const cut = body();
        const broken = open(cut);
        cut.push(header(10_000));
        cut.push(sound(0.3, 10_000));
        await settle();
        cut.fail(new TypeError('network'));
        await expect(broken.heard.received).rejects.toMatchObject({ failure: 'failed' });

        const empty = body();
        const silent = open(empty);
        empty.push(header(10_000));
        empty.end();
        await expect(silent.heard.received).rejects.toMatchObject({ failure: 'failed' });

        const going = body();
        const stopped = open(going);
        going.push(header(10_000));
        going.push(sound(0.5, 10_000));
        await settle();
        const sources = ctx.sources.length;
        stopped.heard.stop();
        await stopped.heard.ended;
        await expect(stopped.heard.received).resolves.toBeUndefined();
        expect(ctx.sources.slice(sources - 1, sources).every((source) => source.stopped)).toBe(true);
    });

    it('does not wait for what a stopped reading had scheduled: the next one starts about now', async () => {
        const ctx = new FakeContext();
        const first = body();
        const second = body();
        const bodies = [first, second];
        const streaming = createPcmStreaming(async () => bodies.shift()!.stream, () => ctx);
        streaming.ready();
        const one = streaming.begin('a', 'v', 1, new AbortController().signal);
        // An engine that makes its sound whole: half a minute of it is scheduled at once.
        first.push(header(10_000));
        first.push(sound(30, 10_000));
        first.end();
        await one.received;
        one.stop();
        // Another reading, asked for after the stop: the player makes the output ready first.
        ctx.currentTime = 12;
        streaming.ready();
        const two = streaming.begin('b', 'v', 1, new AbortController().signal);
        second.push(header(10_000));
        second.push(sound(0.5, 10_000));
        second.end();
        await two.received;
        const started = ctx.sources.at(-1)!.startedAt!;
        expect(started).toBeCloseTo(12.06);
    });
});
