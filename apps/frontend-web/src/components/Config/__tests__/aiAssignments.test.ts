import { describe, expect, it } from 'vitest';
import { effectiveCaptionRowIds, effectiveChatRowId, withCaption, withoutRow } from '../aiAssignments';
import type { AiEndpoint } from '../../../types/settings.generated';

const rows: AiEndpoint[] = [
    { service: 'whisper', url: 'http://127.0.0.1:8604', group: 'gpu1', id: 'w' },
    { service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', model: 'a', id: 'a' },
    { service: 'openai', url: 'http://127.0.0.1:8080/v1', group: 'gpu1', model: 'b', id: 'b' },
    { service: 'openai', url: 'http://127.0.0.1:8080/v1', group: 'gpu1', id: 'no-model' },
];

// The backend's reading (common/ai_backends.rs `AiAssignments::rows_for`).
describe('aiAssignments', () => {
    it('reads unset uses as their defaults and passes over rows that cannot serve', () => {
        expect(effectiveChatRowId(rows, {})).toBe('a');
        expect(effectiveCaptionRowIds(rows, {})).toEqual(['a']);
        expect(effectiveChatRowId(rows, { chat: 'b' })).toBe('b');
        expect(effectiveChatRowId(rows, { chat: 'w' })).toBe('a');
        expect(effectiveCaptionRowIds(rows, { chat: 'b' })).toEqual(['b']);
        expect(effectiveCaptionRowIds(rows, { caption: ['gone', 'no-model'] })).toEqual(['a']);
        expect(effectiveCaptionRowIds(rows, { caption: [] })).toEqual([]);
        // The server's default wins where it was asked (a chat on a hosted API takes no captions).
        expect(effectiveCaptionRowIds(rows, {}, [])).toEqual([]);
        expect(effectiveCaptionRowIds(rows, {}, ['b', 'gone'])).toEqual(['b']);
    });

    it('turns a caption row on and off from the rows in effect', () => {
        expect(withCaption(rows, {}, 'b', true).caption).toEqual(['a', 'b']);
        expect(withCaption(rows, {}, 'a', false).caption).toEqual([]);
    });

    it('takes a removed row out, leaving a use with none to its default', () => {
        expect(withoutRow({ chat: 'a', caption: ['a', 'b'] }, 'a')).toEqual({ caption: ['b'] });
        expect(withoutRow({ caption: ['a'] }, 'a')).toEqual({});
        expect(withoutRow({ chat: 'a' }, undefined)).toEqual({ chat: 'a' });
    });
});
