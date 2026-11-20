import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiClient } from '../../../lib/api';
import { ChatTransportError, chatErrorMessage, chatErrorStatus, isChatAbort } from '../../../chat/chatTransport';
import { isChatBusy, isTurnInProgress } from '../../../chat/chatSessionsApi';
import type { ChatTurnRequest } from '../../../chat/chatTransport';
import { chatTransportError, ragChatTransport } from '../ragChatTransport';

const REQUEST: ChatTurnRequest = {
    text: 'hi',
    attachments: [],
    session_id: 's1',
    operation_followup: null,
    hidden_user_message: false,
    language: 'ja',
    model_id: null,
    permission_mode: 'ask',
    auto_approve_kinds: [],
    thinking: null,
    thinking_level: null,
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('RAG-System as the chat transport', () => {
    it('names a conversation file and a file of the storage by the routes of the app', () => {
        expect(ragChatTransport.attachmentUrl('att-1', 'conv-1')).toBe('/api/fs/ai/chat/sessions/conv-1/attachments/att-1');
        expect(ragChatTransport.fileUrl('u-1')).toBe('/api/fs/files/u-1');
        // The chat takes the methods apart: none may need `this`.
        const { attachmentUrl, attachmentPreviewUrl } = ragChatTransport;
        expect(attachmentUrl('att-2', 'conv-1')).toBe('/api/fs/ai/chat/sessions/conv-1/attachments/att-2');
        expect(attachmentPreviewUrl?.('att-2', 'conv-1')).toBe('/api/fs/ai/chat/sessions/conv-1/attachments/att-2?preview=1');
    });

    // What a turn can do is asked of the app's own backend, which passes on what the chat
    // server last said: the browser asks the chat server nothing itself.
    it('asks its own backend for the capabilities of a turn', async () => {
        const capabilities = { server: { name: 'ai-chat', version: '0.1.0' }, tools: { providers: {}, off: [], names: ['web_search'] } };
        const get = vi.spyOn(apiClient, 'get').mockResolvedValueOnce({ data: capabilities });
        await expect(ragChatTransport.fetchCapabilities({ timeoutMs: 10 })).resolves.toBe(capabilities);
        expect(get).toHaveBeenCalledWith('/api/fs/ai/chat/capabilities', { timeout: 10 });
        // With no chat server the backend answers 503: the chat is told as it reads a failure.
        get.mockRejectedValueOnce(new ApiError({ kind: 'server', status: 503, message: 'chat_unavailable' }));
        const refused = await ragChatTransport.fetchCapabilities().catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(ChatTransportError);
        expect(refused).toMatchObject({ status: 503 });
        get.mockRestore();
    });

    it('saves a file of the conversation into the folder chosen, and answers where the server put it', async () => {
        const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { path: '/docs/reports/a (1).png' } });
        try {
            await expect(ragChatTransport.saveAttachment('att-1', '/docs/reports', 'conv-1')).resolves.toEqual({ place: '/docs/reports/a (1).png' });
            expect(post).toHaveBeenCalledWith('/api/fs/ai/chat/sessions/conv-1/attachments/att-1/save', { parent_path: '/docs/reports' });
        } finally {
            post.mockRestore();
        }
    });

    it('sends a turn as JSON and hands the stream over', async () => {
        const fetch = vi.fn().mockResolvedValue(new Response('data: {}\n\n', { status: 200 }));
        vi.stubGlobal('fetch', fetch);
        const signal = new AbortController().signal;
        const body = await ragChatTransport.startTurn(REQUEST, signal);
        expect(body).not.toBeNull();
        const [url, init] = fetch.mock.calls[0];
        expect(url).toBe('/api/fs/ai/chat');
        expect(init.method).toBe('POST');
        expect(init.headers).toEqual({ 'Content-Type': 'application/json', Accept: 'text/event-stream' });
        expect(init.signal).toBe(signal);
        expect(JSON.parse(init.body)).toEqual(REQUEST);
    });

    it('follows the turn a conversation is running, and says so when there is none', async () => {
        const fetch = vi.fn()
            .mockResolvedValueOnce(new Response('data: {}\n\n', { status: 200 }))
            .mockResolvedValueOnce(new Response(null, { status: 204 }));
        vi.stubGlobal('fetch', fetch);
        expect(await ragChatTransport.followTurn('s1')).not.toBe('idle');
        expect(fetch.mock.calls[0][0]).toBe('/api/fs/ai/chat/sessions/s1/stream');
        expect(fetch.mock.calls[0][1].headers).toEqual({ Accept: 'text/event-stream' });
        expect(await ragChatTransport.followTurn('s1')).toBe('idle');
    });

    it('stops the conversation it is given', async () => {
        const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
        vi.stubGlobal('fetch', fetch);
        await ragChatTransport.stopTurn('session-1');
        const [url, init] = fetch.mock.calls[0];
        expect(url).toBe('/api/fs/ai/chat/stop');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body)).toEqual({ session_id: 'session-1' });
    });

    it('tells the chat why a call failed: the status, the code and the server\'s words', async () => {
        vi.stubGlobal('fetch', vi.fn()
            .mockResolvedValueOnce(json(409, { error: 'turn_in_progress', message: 'This conversation is already answering' }))
            .mockResolvedValueOnce(json(429, { error: 'chat_busy', message: 'Busy' }))
            .mockResolvedValueOnce(new Response('', { status: 404 })));
        const refused = await ragChatTransport.startTurn(REQUEST).catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(ChatTransportError);
        expect(isTurnInProgress(refused)).toBe(true);
        expect(chatErrorMessage(refused, 'fallback')).toBe('This conversation is already answering');
        expect(isChatBusy(await ragChatTransport.startTurn(REQUEST).catch((error: unknown) => error))).toBe(true);
        const gone = await ragChatTransport.stopTurn('s1').catch((error: unknown) => error);
        expect(chatErrorStatus(gone)).toBe(404);
        expect(chatErrorMessage(gone, 'fallback')).toBe('fallback');
    });

    it('tells a cancelled request from a failed one', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('aborted', 'AbortError')));
        const cancelled = await ragChatTransport.startTurn(REQUEST).catch((error: unknown) => error);
        expect(isChatAbort(cancelled)).toBe(true);
        expect(isChatAbort(new ChatTransportError({ message: 'Failed to fetch' }))).toBe(false);
        expect(isChatAbort(new Error('x'))).toBe(false);
    });

    it('turns only the app client\'s failures into the chat\'s', () => {
        const failure = new ApiError({ kind: 'server', status: 500, code: 'boom', message: 'x', detail: 'words' });
        const told = chatTransportError(failure);
        expect(told).toBeInstanceOf(ChatTransportError);
        expect(told).toMatchObject({ status: 500, code: 'boom', detail: 'words', canceled: false });
        const other = new TypeError('not ours');
        expect(chatTransportError(other)).toBe(other);
    });
});
