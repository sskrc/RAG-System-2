/**
 * The words of a recording as the server hands them on (`ChatTransport.transcribe`, server-sent events,
 * ai-chat-move-back-c10 `audio-streaming-ui-2026-11-20.md`): a `delta` for each window AI-Router has heard
 * (a long recording) or all at once (a short one), then the whole in `done`; or an `error` when the
 * transcription broke off after it began (what is refused before it begins is a status, not an event).
 */

export type VoiceEvent =
    | { type: 'delta'; text: string }
    | { type: 'done'; text: string; language: string }
    | { type: 'error'; message: string };

/** One frame of the stream as the event it says, or none for a frame of a kind this does not know. */
const eventOf = (name: string, data: string): VoiceEvent | null => {
    let body: unknown;
    try {
        body = JSON.parse(data);
    } catch {
        return null;
    }
    if (typeof body !== 'object' || body === null) return null;
    const fields = body as { text?: unknown; language?: unknown; message?: unknown };
    switch (name) {
        case 'delta':
            return typeof fields.text === 'string' ? { type: 'delta', text: fields.text } : null;
        case 'done':
            return typeof fields.text === 'string' ? { type: 'done', text: fields.text, language: typeof fields.language === 'string' ? fields.language : '' } : null;
        case 'error':
            return { type: 'error', message: typeof fields.message === 'string' ? fields.message : '' };
        default:
            return null;
    }
};

/** Read `body` to its end, handing each event to `onEvent` as its frame is whole (however the bytes were cut). */
export const readVoiceEvents = async (
    body: ReadableStream<Uint8Array> | null | undefined,
    onEvent: (event: VoiceEvent) => void,
): Promise<void> => {
    const reader = body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    let buffer = '';
    const frame = (raw: string) => {
        let name = 'message';
        const data: string[] = [];
        for (const line of raw.split('\n')) {
            if (line.startsWith('event:')) name = line.slice(6).trim();
            else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        }
        const event = eventOf(name, data.join('\n'));
        if (event) onEvent(event);
    };
    for (;;) {
        const { done, value } = await reader.read();
        if (value) buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
            const raw = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (raw.trim()) frame(raw);
        }
        if (done) {
            buffer += decoder.decode().replace(/\r\n/g, '\n');
            if (buffer.trim()) frame(buffer);
            return;
        }
    }
};
