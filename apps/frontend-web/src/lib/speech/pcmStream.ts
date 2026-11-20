import { SpeechError } from './speechError';
import { frameChannels, WavStreamParser, type WavFormat } from './wavStream';

/**
 * A reading's sound played as it arrives (ai-chat-move-back-c10 `audio-streaming-ui-2026-11-20.md`):
 * the body of the speech request is read piece by piece, the WAV's head found, and the sound handed to
 * Web Audio in buffers scheduled one after another on the output's own clock, so the first sound comes with
 * the first words of AI-Router's reading and not when the whole text is made.
 *
 * `AudioBufferSourceNode`s and not an `AudioWorklet`: a worklet needs a secure context, which a page on
 * plain HTTP (the development server) is not. The player's own sequencing (the next piece of the text is
 * asked for when this one's bytes are all here) is the player's (`audioPlayer.ts`); the clock the pieces
 * are scheduled on is shared, so the pieces follow one another without a gap.
 */

/** One piece's sound, being played as it arrives. */
export interface StreamedSound {
    /** All its bytes are here (rejects with a `SpeechError`: it broke off, or was no sound). */
    received: Promise<void>;
    /** The first of its sound is sounding. */
    started: Promise<void>;
    /** The last of its sound has been played. */
    ended: Promise<void>;
    /** Stops it where it is. */
    stop(): void;
}

/** What the browser has for playing a reading as it arrives. */
export interface PcmStreaming {
    /**
     * Called at once when a reading is asked for (in the click that asked, before anything is waited for):
     * makes the output ready (a context is resumed by a gesture). False where there is none, and the
     * pieces are made whole and played from a file instead.
     */
    ready(): boolean;
    /** Begin a piece: its request is made and its sound scheduled as it comes. */
    begin(text: string, voice: string, speed: number, signal: AbortSignal): StreamedSound;
}

/** The parts of an `AudioContext` this uses (a fake stands in for it in tests). */
export interface OutputContext {
    readonly currentTime: number;
    readonly destination: unknown;
    resume(): Promise<void>;
    createBuffer(channels: number, length: number, sampleRate: number): OutputBuffer;
    createBufferSource(): OutputSource;
}

export interface OutputBuffer {
    getChannelData(channel: number): Float32Array;
}

export interface OutputSource {
    buffer: OutputBuffer | null;
    onended: (() => void) | null;
    connect(destination: unknown): unknown;
    start(when?: number): void;
    stop(): void;
}

/** The sound waits for this much before it is scheduled, so a first piece is not played in crumbs. */
const FIRST_SECONDS = 0.15;
/** A piece of the sound is handed on when this much is here (not a buffer for each network piece). */
const BUFFER_SECONDS = 0.1;
/** The output's own delay before what is scheduled sounds. */
const LEAD_SECONDS = 0.06;

/** `open` is the request for the sound: its body, or why not (a `SpeechError`). */
export const createPcmStreaming = (
    open: (text: string, voice: string, speed: number, signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>,
    output: () => OutputContext | null,
): PcmStreaming => {
    let context: OutputContext | null = null;
    // The moment on the context's clock where what is scheduled ends: the next piece follows it.
    let next = 0;
    return {
        ready: () => {
            context ??= output();
            if (!context) return false;
            // A reading is asked for after the one before it was stopped or ended (the player stops it first): what was
            // scheduled for that one, which an engine that makes its sound whole may have put far ahead, is not waited for.
            next = 0;
            void context.resume().catch(() => undefined);
            return true;
        },
        begin: (text, voice, speed, signal) => {
            const ctx = context;
            if (!ctx) throw new SpeechError('failed');
            return play(ctx, () => open(text, voice, speed, signal), signal, () => next, (at) => {
                next = at;
            });
        },
    };
};

const play = (
    ctx: OutputContext,
    open: () => Promise<ReadableStream<Uint8Array>>,
    signal: AbortSignal,
    readNext: () => number,
    writeNext: (at: number) => void,
): StreamedSound => {
    const sources = new Set<OutputSource>();
    let stopped = false;
    let allReceived = false;
    let begun = false;
    let readerRef: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let resolveStarted: () => void = () => undefined;
    let resolveEnded: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
        resolveStarted = resolve;
    });
    const ended = new Promise<void>((resolve) => {
        resolveEnded = resolve;
    });
    const finishIfOver = () => {
        if ((allReceived && sources.size === 0) || stopped) resolveEnded();
    };

    const schedule = (format: WavFormat, frames: Uint8Array) => {
        const channels = frameChannels(frames, format.channels);
        const length = channels[0]?.length ?? 0;
        if (length === 0 || stopped) return;
        const buffer = ctx.createBuffer(format.channels, length, format.sampleRate);
        channels.forEach((data, channel) => buffer.getChannelData(channel).set(data));
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        const at = Math.max(readNext(), ctx.currentTime + LEAD_SECONDS);
        writeNext(at + length / format.sampleRate);
        source.onended = () => {
            sources.delete(source);
            finishIfOver();
        };
        sources.add(source);
        source.start(at);
        if (!begun) {
            begun = true;
            resolveStarted();
        }
    };

    const received = (async () => {
        const parser = new WavStreamParser();
        let format: WavFormat | null = null;
        // What has come and is not scheduled yet, until there is enough to make a buffer of.
        let waiting: Uint8Array[] = [];
        let waitingBytes = 0;
        const flush = () => {
            if (!format || waitingBytes === 0) return;
            const all = new Uint8Array(waitingBytes);
            let at = 0;
            for (const piece of waiting) {
                all.set(piece, at);
                at += piece.length;
            }
            waiting = [];
            waitingBytes = 0;
            schedule(format, all);
        };
        try {
            const reader = (await open()).getReader();
            readerRef = reader;
            for (;;) {
                const { done, value } = await reader.read();
                if (stopped) return;
                if (done) break;
                if (!value || value.length === 0) continue;
                const pushed = parser.push(value);
                if (pushed.format) format = pushed.format;
                if (pushed.frames.length > 0) {
                    waiting.push(pushed.frames.slice());
                    waitingBytes += pushed.frames.length;
                }
                if (format) {
                    const seconds = waitingBytes / (format.sampleRate * format.channels * 2);
                    if (seconds >= (begun ? BUFFER_SECONDS : FIRST_SECONDS)) flush();
                }
            }
            if (stopped) return;
            // A reading that broke off in the head or in a frame is a failure, not an end.
            if (!format || parser.cut) throw new SpeechError('failed');
            flush();
            if (!begun) throw new SpeechError('failed');
        } catch (error) {
            if (stopped || signal.aborted) return;
            if (error instanceof SpeechError) throw error;
            // A head that is no sound this plays, or a read that broke: the reading failed.
            throw new SpeechError('failed');
        } finally {
            allReceived = true;
            finishIfOver();
        }
    })();

    return {
        received,
        started,
        ended,
        stop: () => {
            if (stopped) return;
            stopped = true;
            void readerRef?.cancel().catch(() => undefined);
            for (const source of sources) {
                source.onended = null;
                try {
                    source.stop();
                } catch {
                    // A source that never started has nothing to stop.
                }
            }
            sources.clear();
            resolveEnded();
        },
    };
};

/** The browser's Web Audio output, or none (a page with no `AudioContext`). */
export const browserOutput = (): OutputContext | null => {
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return null;
    try {
        return new Context() as unknown as OutputContext;
    } catch {
        return null;
    }
};
