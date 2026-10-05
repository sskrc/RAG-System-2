import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../lib/api';
import {
    hydrateStoredMessage,
    hydrateStoredMessages,
    isTurnInProgress,
    stopChatTurn,
} from '../chatSessionsApi';
import type { StoredMessage } from '../chatSessionsApi';

const row = (overrides: Partial<StoredMessage>): StoredMessage => ({
    id: 'm1',
    seq: 1,
    role: 'assistant',
    content: '',
    thinking: null,
    tool_trace: null,
    sources: null,
    presented_files: null,
    todos: null,
    hidden: false,
    status: 'complete',
    created_at: 0,
    updated_at: 0,
    attachments: [],
    ...overrides,
});

describe('hydrateStoredMessage', () => {
    it('points an attachment at its URL instead of inlining the bytes', () => {
        const message = hydrateStoredMessage(
            row({
                role: 'user',
                content: '見て',
                attachments: [{
                    id: 'att-1',
                    position: 0,
                    kind: 'image',
                    name: 'a.png',
                    mime: 'image/png',
                    size: 1234,
                    truncated: false,
                    preview: null,
                }],
            }),
            'stopped',
        );
        expect(message.attachments?.[0].previewUrl).toBe('/api/fs/ai/chat/attachments/att-1');
        // Nothing base64 comes back with the conversation any more.
        expect(message.attachments?.[0].dataUrl).toBeUndefined();
    });

    it('keeps a text attachment readable from its stored preview', () => {
        const message = hydrateStoredMessage(
            row({
                role: 'user',
                attachments: [{
                    id: 'att-2',
                    position: 0,
                    kind: 'text',
                    name: 'notes.txt',
                    mime: 'text/plain',
                    size: 20,
                    truncated: true,
                    preview: 'first lines',
                }],
            }),
            'stopped',
        );
        expect(message.attachments?.[0].content).toBe('first lines');
        expect(message.attachments?.[0].truncated).toBe(true);
    });

    it('marks a text attachment whose preview is only the start of what was stored (PA-246)', () => {
        const text = (preview: string, size: number) => hydrateStoredMessage(
            row({
                role: 'user',
                attachments: [{ id: 'att-3', position: 0, kind: 'text', name: 'a.txt', mime: 'text/plain', size, truncated: false, preview }],
            }),
            'stopped',
        ).attachments?.[0];
        expect(text('a'.repeat(512), 4000)?.partialContent).toBe(true);
        // 512 kana are 1536 bytes: a preview that is the whole text is not partial.
        expect(text('あ'.repeat(512), 1536)?.partialContent).toBeUndefined();
        expect(text('short', 5)?.partialContent).toBeUndefined();
    });

    it('labels an interrupted turn that produced nothing', () => {
        const message = hydrateStoredMessage(row({ status: 'stopped', content: '' }), '中断しました');
        expect(message.content).toBe('中断しました');
    });

    it('leaves an interrupted turn that did produce a trace alone', () => {
        const message = hydrateStoredMessage(
            row({ status: 'stopped', content: '', tool_trace: [{ type: 'tool_start', tool: 'read_file' }] }),
            '中断しました',
        );
        // The timeline speaks for itself; a "stopped" line on top reads as
        // if the tools had not run.
        expect(message.content).toBe('');
    });

    it('never restores a message as still streaming', () => {
        // The row belongs to a turn some other tab is running; this one is
        // not receiving its tokens and must not show a live cursor.
        const message = hydrateStoredMessage(row({ status: 'streaming', content: '途中' }), 'stopped');
        expect(message.isStreaming).toBe(false);
    });

    it('carries the row number an edit truncates from', () => {
        expect(hydrateStoredMessage(row({ seq: 7 }), 'stopped').seq).toBe(7);
    });
});

describe('hydrateStoredMessages', () => {
    it('drops the rows that are prompt-only', () => {
        const thread = hydrateStoredMessages(
            [
                row({ id: 'a', seq: 1, role: 'user', content: 'hi' }),
                // The follow-up written after an approved operation.
                row({ id: 'b', seq: 2, role: 'system', content: '操作は成功しました', hidden: true }),
                // The instruction that resumed the turn.
                row({ id: 'c', seq: 3, role: 'user', content: '続けて', hidden: true }),
                row({ id: 'd', seq: 4, role: 'assistant', content: 'done' }),
            ],
            'stopped',
        );
        expect(thread.map((message) => message.content)).toEqual(['hi', 'done']);
    });
});

describe('a turn still running (PA-194)', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('tells the server refusing a second turn apart from a failed connection', () => {
        const refused = new ApiError({ kind: 'client', status: 409, code: 'turn_in_progress', message: 'This conversation is already answering' });
        expect(isTurnInProgress(refused)).toBe(true);
        expect(isTurnInProgress(new ApiError({ kind: 'client', status: 409, code: 'conflict', message: 'x' }))).toBe(false);
        expect(isTurnInProgress(new ApiError({ kind: 'network', message: 'Failed to fetch' }))).toBe(false);
        expect(isTurnInProgress(new Error('409'))).toBe(false);
    });

    it('stops the conversation it is given, and reads 404 as nothing to stop', async () => {
        const fetch = vi.fn()
            .mockResolvedValueOnce(new Response(null, { status: 204 }))
            .mockResolvedValueOnce(new Response('', { status: 404 }));
        vi.stubGlobal('fetch', fetch);
        expect(await stopChatTurn('session-1')).toBe(true);
        const [url, init] = fetch.mock.calls[0];
        expect(url).toBe('/api/fs/ai/chat/stop');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body)).toEqual({ session_id: 'session-1' });
        expect(await stopChatTurn('session-1')).toBe(false);
    });
});
