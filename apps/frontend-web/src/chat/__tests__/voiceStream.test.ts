import { describe, expect, it } from 'vitest';
import { readVoiceEvents, type VoiceEvent } from '../voiceStream';

const bodyOf = (pieces: (string | Uint8Array)[]): ReadableStream<Uint8Array> => new ReadableStream({
    start: (controller) => {
        for (const piece of pieces) controller.enqueue(typeof piece === 'string' ? new TextEncoder().encode(piece) : piece);
        controller.close();
    },
});

const read = async (pieces: (string | Uint8Array)[]): Promise<VoiceEvent[]> => {
    const events: VoiceEvent[] = [];
    await readVoiceEvents(bodyOf(pieces), (event) => events.push(event));
    return events;
};

const stream = 'event: delta\ndata: {"text":"こんにちは"}\n\nevent: delta\ndata: {"text":"世界"}\n\nevent: done\ndata: {"text":"こんにちは世界","language":"ja"}\n\n';

describe('the words of a recording as they come', () => {
    it('reads each window as it is whole and then the whole, however the bytes are cut', async () => {
        const whole = [
            { type: 'delta', text: 'こんにちは' },
            { type: 'delta', text: '世界' },
            { type: 'done', text: 'こんにちは世界', language: 'ja' },
        ];
        expect(await read([stream])).toEqual(whole);
        // One byte at a time: a frame is told when its blank line is here, and a letter cut in the middle is not lost.
        const bytes = new TextEncoder().encode(stream);
        expect(await read(Array.from(bytes, (byte) => new Uint8Array([byte])))).toEqual(whole);
        expect(await read(stream.match(/[\s\S]{1,11}/g) ?? [])).toEqual(whole);
        expect(await read([stream.replace(/\n/g, '\r\n')])).toEqual(whole);
    });

    it('tells a delta before the rest of the stream is there', async () => {
        const events: VoiceEvent[] = [];
        let release!: () => void;
        const held = new ReadableStream<Uint8Array>({
            start: (controller) => {
                controller.enqueue(new TextEncoder().encode('event: delta\ndata: {"text":"a"}\n\n'));
                release = () => controller.close();
            },
        });
        const reading = readVoiceEvents(held, (event) => events.push(event));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(events).toEqual([{ type: 'delta', text: 'a' }]);
        release();
        await reading;
    });

    it('says an error event, and passes over a frame it does not know, or that is not JSON', async () => {
        expect(await read(['event: error\ndata: {"message":"AI-Router の文字起こしが途中で切れました"}\n\n'])).toEqual([{ type: 'error', message: 'AI-Router の文字起こしが途中で切れました' }]);
        expect(await read(['event: later\ndata: {"x":1}\n\nevent: delta\ndata: not json\n\n: a comment\n\nevent: delta\ndata: {"text":"ok"}\n\n'])).toEqual([{ type: 'delta', text: 'ok' }]);
        expect(await read([])).toEqual([]);
        expect(await readVoiceEvents(null, () => undefined)).toBeUndefined();
    });

    it('takes a last frame that the stream ended on without its blank line', async () => {
        expect(await read(['event: done\ndata: {"text":"x","language":"en"}'])).toEqual([{ type: 'done', text: 'x', language: 'en' }]);
    });
});
