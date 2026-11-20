/**
 * The page's end of a dialogue call (voice-call-dialogue-2026-11-21.md): the microphone captured at
 * the model's rate and cut into frames by a worklet, the WebSocket to the server's door for the
 * conversation, and the model's frames played one after another.
 * What the server says goes out as `DialogueEvent`s (`dialogueSession.ts`); this holds the devices
 * and the socket, nothing of what the call means.
 *
 * Messages are the wire's: a binary message is exactly one frame (PCM16 little-endian, mono, 24 kHz,
 * 3,200 samples, 6,400 bytes) both ways; text is JSON with a `type` (`start`, `wait`, `ready`, `text`,
 * `error`, `end`). The microphone's frames are sent only from `ready` on (before it nothing is
 * listening, and the server's idle limit has not begun).
 *
 * The context is made at 24,000 Hz so nothing in the page resamples the model's voice; a browser that
 * makes it at another rate is not served (`unsupported`). The capture worklet needs a secure context,
 * as the microphone does.
 */

import { DIALOGUE_SAMPLE_RATE, FRAME_BYTES, pcm16ToFloat } from './dialogueFrames';
import type { DialogueEvent } from './dialogueSession';

/** Frames wait this long on the context's clock before the first sounds, so network jitter is not heard. */
const LEAD_SECONDS = 0.12;
/** The socket holds back no more than this of the microphone (a stalled connection drops frames, it does not lag). */
const MAX_BUFFERED_BYTES = 8 * FRAME_BYTES;
/** After the user ends the call the socket is given this long to be closed by the server (which writes the words first). */
const CLOSE_WAIT_MS = 5000;

/** The model's frames, played one after another on the context's clock. */
class DialoguePlayer {
    readonly #context: AudioContext;
    readonly #sources = new Set<AudioBufferSourceNode>();
    #next = 0;

    constructor(context: AudioContext) {
        this.#context = context;
    }

    push(frame: ArrayBuffer): void {
        const samples = pcm16ToFloat(frame);
        if (samples.length === 0) return;
        const context = this.#context;
        const buffer = context.createBuffer(1, samples.length, DIALOGUE_SAMPLE_RATE);
        buffer.getChannelData(0).set(samples);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        // Behind the clock (the first frame, or the network stalled): lead again, so what follows is not in crumbs.
        const at = this.#next > context.currentTime + 0.01 ? this.#next : context.currentTime + LEAD_SECONDS;
        this.#next = at + samples.length / DIALOGUE_SAMPLE_RATE;
        source.onended = () => this.#sources.delete(source);
        this.#sources.add(source);
        source.start(at);
    }

    stop(): void {
        for (const source of this.#sources) {
            source.onended = null;
            try {
                source.stop();
            } catch {
                // A source that never started has nothing to stop.
            }
        }
        this.#sources.clear();
        this.#next = 0;
    }
}

export interface DialogueCallOptions {
    /** The socket's URL (`ws:` or `wss:`). */
    url: string;
    /** One of the model's languages (`ja`, `en`, ...). */
    language: string;
    onEvent: (event: DialogueEvent) => void;
    /** The socket is closed (or never opened): what the server kept of the call is in the conversation by now. */
    onClosed: () => void;
}

/** Whether this page can hold a call: a secure context with the microphone, Web Audio and worklets. */
export const dialogueSupported = (): boolean => (
    typeof window !== 'undefined'
    && window.isSecureContext
    && typeof navigator.mediaDevices?.getUserMedia === 'function'
    && typeof AudioContext !== 'undefined'
    && typeof AudioWorkletNode !== 'undefined'
);

export class DialogueCall {
    readonly #options: DialogueCallOptions;
    #context: AudioContext | null = null;
    #stream: MediaStream | null = null;
    #node: AudioWorkletNode | null = null;
    #socket: WebSocket | null = null;
    #player: DialoguePlayer | null = null;
    #live = false;
    #opened = false;
    #finished = false;
    #disposed = false;
    #ended = false;
    #closeTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(options: DialogueCallOptions) {
        this.#options = options;
    }

    /**
     * Open the microphone and the socket. Call it in the click that started the call (a context is resumed
     * by a gesture). Failures are events, not throws.
     */
    async start(): Promise<void> {
        const { onEvent } = this.#options;
        if (!dialogueSupported()) {
            onEvent({ type: 'unsupported' });
            this.#closed();
            return;
        }
        try {
            const context = new AudioContext({ sampleRate: DIALOGUE_SAMPLE_RATE, latencyHint: 'interactive' });
            this.#context = context;
            void context.resume().catch(() => undefined);
            this.#player = new DialoguePlayer(context);
            if (context.sampleRate !== DIALOGUE_SAMPLE_RATE) throw new UnsupportedRate();
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            });
            if (this.#disposed || this.#ended) {
                stream.getTracks().forEach((track) => track.stop());
                this.#release();
                this.#closed();
                return;
            }
            this.#stream = stream;
            const { default: workletUrl } = await import('./dialogueCapture.worklet?worker&url');
            await context.audioWorklet.addModule(workletUrl);
            if (this.#disposed || this.#ended) {
                this.#release();
                this.#closed();
                return;
            }
            const node = new AudioWorkletNode(context, 'dialogue-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
            this.#node = node;
            // A node that nothing listens to may not be run: it goes to the speakers at no volume.
            const silent = context.createGain();
            silent.gain.value = 0;
            context.createMediaStreamSource(stream).connect(node);
            node.connect(silent);
            silent.connect(context.destination);
            node.port.onmessage = (message: MessageEvent<ArrayBuffer>) => this.#sendFrame(message.data);
        } catch (error) {
            this.#release();
            if (this.#disposed || this.#ended) {
                this.#closed();
                return;
            }
            onEvent({ type: error instanceof UnsupportedRate || error instanceof TypeError ? 'unsupported' : 'microphoneFailed' });
            this.#closed();
            return;
        }
        this.#connect();
    }

    #connect(): void {
        const { url, language, onEvent } = this.#options;
        const socket = new WebSocket(url);
        socket.binaryType = 'arraybuffer';
        this.#socket = socket;
        socket.onopen = () => {
            this.#opened = true;
            socket.send(JSON.stringify({ type: 'start', language }));
        };
        socket.onmessage = (message: MessageEvent<string | ArrayBuffer>) => {
            if (this.#disposed) return;
            if (typeof message.data !== 'string') {
                if (this.#live && message.data.byteLength === FRAME_BYTES) this.#player?.push(message.data);
                return;
            }
            const event = readControl(message.data);
            if (!event) return;
            if (event.type === 'ready') this.#live = true;
            if (event.type === 'error' || event.type === 'end') {
                this.#finished = true;
                this.#live = false;
            }
            onEvent(event);
        };
        socket.onclose = () => {
            if (this.#closeTimer) clearTimeout(this.#closeTimer);
            this.#closeTimer = null;
            const wasFinished = this.#finished;
            this.#live = false;
            this.#release();
            if (!wasFinished && !this.#disposed) {
                // A socket that never opened was refused (the call is not offered, or one is open already).
                this.#finished = true;
                onEvent(this.#opened ? { type: 'closed' } : { type: 'error', code: 'unavailable' });
            }
            this.#closed();
        };
        socket.onerror = () => undefined;
    }

    #sendFrame(frame: ArrayBuffer): void {
        const socket = this.#socket;
        if (!this.#live || !socket || socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > MAX_BUFFERED_BYTES) return;
        socket.send(frame);
    }

    #closed(): void {
        if (this.#disposed) return;
        this.#disposed = true;
        this.#options.onClosed();
    }

    #release(): void {
        this.#live = false;
        this.#player?.stop();
        if (this.#node) this.#node.port.onmessage = null;
        this.#node?.disconnect();
        this.#node = null;
        this.#stream?.getTracks().forEach((track) => track.stop());
        this.#stream = null;
        if (this.#context && this.#context.state !== 'closed') void this.#context.close().catch(() => undefined);
        this.#context = null;
    }

    /**
     * The user ended the call: the microphone and the sound stop at once, the server is told, and the
     * socket is left to be closed by the server (which writes the model's words into the conversation
     * first; `onClosed` says when), or closed here after a few seconds.
     */
    end(): void {
        if (this.#ended) return;
        this.#ended = true;
        this.#release();
        const socket = this.#socket;
        // Not opened yet (the microphone is still being asked for, or the socket is connecting): nothing to wait for.
        if (!socket) return;
        if (socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CONNECTING) {
            socket.onclose = null;
            socket.close();
            this.#closed();
            return;
        }
        this.#finished = true;
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'end', reason: 'client' }));
        this.#closeTimer = setTimeout(() => socket.close(), CLOSE_WAIT_MS);
    }

    /** The page is leaving: everything goes, and nothing is reported. */
    dispose(): void {
        this.#disposed = true;
        if (this.#closeTimer) clearTimeout(this.#closeTimer);
        this.#release();
        const socket = this.#socket;
        if (socket) {
            socket.onclose = null;
            socket.onmessage = null;
            socket.close();
        }
    }
}

class UnsupportedRate extends Error {}

/** A text message of the server as an event; none for one that is not the wire's. */
const readControl = (text: string): DialogueEvent | null => {
    let message: unknown;
    try {
        message = JSON.parse(text);
    } catch {
        return null;
    }
    if (typeof message !== 'object' || message === null) return null;
    const fields = message as Record<string, unknown>;
    switch (fields.type) {
        case 'wait':
            return typeof fields.stage === 'string' ? { type: 'wait', stage: fields.stage, ahead: Number(fields.ahead) || 0 } : null;
        case 'ready':
            return { type: 'ready', maxSeconds: Number(fields.max_seconds) || 0 };
        case 'text':
            return typeof fields.text === 'string' ? { type: 'text', text: fields.text } : null;
        case 'error':
            return { type: 'error', code: typeof fields.code === 'string' ? fields.code : 'engine_failed' };
        case 'end':
            return { type: 'end', reason: typeof fields.reason === 'string' ? fields.reason : 'done' };
        default:
            return null;
    }
};
