/* The page's end of the sound: an AudioContext at the engine's own sample rate, and the
   Worklet in it (fm.worklet.ts) that plays what the Worker sends.

   The context is made at the rate the engine makes PCM at (PMD: 55467 Hz), so nothing in the
   page resamples: the browser converts to the device's rate itself, once, and the samples
   that reach it are the engine's samples. If the browser makes the context at another rate
   (`ctx.sampleRate !== rate`), the pitch would be wrong, so that is refused and not played. */

import type { WorkletEvent, WorkletRequest } from './engine-protocol';

export interface FmAudioOutput {
    readonly sampleRate: number;
    /** The context's clock (seconds): what the anchors of the Worklet are on. */
    now(): number;
    /** A new channel to the Worklet; the returned port is the Worker's end. */
    openChannel(): MessagePort;
    send(request: WorkletRequest): void;
    /** Starts the context (a gesture of the user is needed the first time). */
    resume(): Promise<void>;
    /** Where the Worklet's events arrive. */
    onEvent: ((event: WorkletEvent) => void) | null;
    /** The output's signal, for the spectrum: connected to the speakers. */
    readonly analyser: AnalyserNode;
    close(): void;
}

export async function createAudioOutput(sampleRate: number, workletUrl: string): Promise<FmAudioOutput> {
    const context = new AudioContext({ sampleRate, latencyHint: 'interactive' });
    let node: AudioWorkletNode;
    let analyser: AnalyserNode;
    try {
        if (context.sampleRate !== sampleRate) throw new Error(`the browser made the AudioContext at ${context.sampleRate} Hz, not ${sampleRate} Hz`);
        await context.audioWorklet.addModule(workletUrl);
        node = new AudioWorkletNode(context, 'fm-pcm', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
        analyser = context.createAnalyser();
        node.connect(analyser);
        analyser.connect(context.destination);
    } catch (error) {
        // whatever failed, the context is not left running (it holds the audio device)
        void context.close();
        throw error;
    }
    let channel: MessageChannel | null = null;
    const output: FmAudioOutput = {
        sampleRate,
        now: () => context.currentTime,
        openChannel() {
            channel?.port1.close();
            channel = new MessageChannel();
            node.port.postMessage({ type: 'port', port: channel.port1 } satisfies WorkletRequest, [channel.port1]);
            return channel.port2;
        },
        send: (request) => node.port.postMessage(request),
        resume: () => context.resume(),
        onEvent: null,
        analyser,
        close() {
            node.port.onmessage = null;
            node.disconnect();
            void context.close();
        },
    };
    node.port.onmessage = (event: MessageEvent<WorkletEvent>) => output.onEvent?.(event.data);
    return output;
}
