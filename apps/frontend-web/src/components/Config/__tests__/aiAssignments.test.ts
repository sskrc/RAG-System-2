import { describe, expect, it } from 'vitest';
import { assignRows, assignedTranslationRowIds, effectiveCaptionRowIds, effectiveChatRowIds, withoutRow } from '../aiAssignments';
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
        expect(effectiveChatRowIds(rows, {})).toEqual(['a']);
        expect(effectiveCaptionRowIds(rows, {})).toEqual(['a']);
        expect(effectiveChatRowIds(rows, { chat: ['b'] })).toEqual(['b']);
        expect(effectiveChatRowIds(rows, { chat: ['w'] })).toEqual(['a']);
        expect(effectiveCaptionRowIds(rows, { chat: ['b'] })).toEqual(['b']);
        expect(effectiveCaptionRowIds(rows, { caption: ['gone', 'no-model'] })).toEqual(['a']);
        expect(effectiveCaptionRowIds(rows, { caption: [] })).toEqual([]);
        // The server's default wins where it was asked (a chat on a hosted API takes no captions).
        expect(effectiveCaptionRowIds(rows, {}, [])).toEqual([]);
        expect(effectiveCaptionRowIds(rows, {}, ['b', 'gone'])).toEqual(['b']);
        expect(assignedTranslationRowIds(rows, {})).toBeNull();
        expect(assignedTranslationRowIds(rows, { subtitle_translation: ['gone'] })).toBeNull();
    });

    it('takes several rows, in the table order', () => {
        expect(effectiveChatRowIds(rows, { chat: ['b', 'a'] })).toEqual(['a', 'b']);
        expect(effectiveCaptionRowIds(rows, { chat: ['b', 'a'] })).toEqual(['a', 'b']);
        expect(assignedTranslationRowIds(rows, { subtitle_translation: ['b', 'w', 'a'] })).toEqual(['a', 'b']);
    });

    it('writes the rows of a use, and the default back as nothing', () => {
        expect(assignRows({}, 'chat', ['a', 'b'])).toEqual({ chat: ['a', 'b'] });
        expect(assignRows({ chat: ['a'], caption: ['a'] }, 'caption', [])).toEqual({ chat: ['a'], caption: [] });
        expect(assignRows({ chat: ['a'], subtitle_translation: ['b'] }, 'subtitle_translation', null)).toEqual({ chat: ['a'] });
    });

    it('takes a removed row out, leaving a use with none to its default', () => {
        expect(withoutRow({ chat: ['a', 'b'], caption: ['a'] }, 'a')).toEqual({ chat: ['b'] });
        expect(withoutRow({ caption: ['a'] }, 'a')).toEqual({});
        expect(withoutRow({ chat: ['a'] }, undefined)).toEqual({ chat: ['a'] });
        expect(withoutRow({ chat: ['a'], subtitle_translation: ['a'] }, 'a', ['chat'])).toEqual({ subtitle_translation: ['a'] });
    });
});
