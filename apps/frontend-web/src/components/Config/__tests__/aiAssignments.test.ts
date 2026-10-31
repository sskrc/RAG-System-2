import { describe, expect, it } from 'vitest';
import { assignChat, assignRows, assignedTranslationRowIds, chatBundles, effectiveCaptionRowIds, effectiveChatChoice, effectiveChatRowId, withoutRow } from '../aiAssignments';
import type { AiEndpoint, ModelBundle } from '../../../types/settings.generated';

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
        expect(assignedTranslationRowIds(rows, {})).toBeNull();
        expect(assignedTranslationRowIds(rows, { subtitle_translation: ['gone'] })).toBeNull();
    });

    it('takes several rows of the captions and the subtitles, in the table order', () => {
        expect(effectiveCaptionRowIds(rows, { caption: ['b', 'a'] })).toEqual(['a', 'b']);
        expect(assignedTranslationRowIds(rows, { subtitle_translation: ['b', 'w', 'a'] })).toEqual(['a', 'b']);
    });

    it('writes the rows of a use, and the default back as nothing', () => {
        expect(assignChat({ caption: ['a'] }, 'b')).toEqual({ chat: 'b', caption: ['a'] });
        expect(assignRows({ chat: 'a', caption: ['a'] }, 'caption', [])).toEqual({ chat: 'a', caption: [] });
        expect(assignRows({ chat: 'a', subtitle_translation: ['b'] }, 'subtitle_translation', null)).toEqual({ chat: 'a' });
    });

    it('takes a removed row out, leaving a use with none to its default', () => {
        expect(withoutRow({ chat: 'a', caption: ['a', 'b'] }, 'a')).toEqual({ caption: ['b'] });
        expect(withoutRow({ caption: ['a'] }, 'a')).toEqual({});
        expect(withoutRow({ chat: 'a' }, undefined)).toEqual({ chat: 'a' });
        expect(withoutRow({ chat: 'a', subtitle_translation: ['a'] }, 'a', ['chat'])).toEqual({ subtitle_translation: ['a'] });
    });

    // ai-router-2026-11-01.md F5: the chat's default may be a bundle, read as
    // the backend's `Settings::chat_default_bundle` does.
    it('offers the bundles that have a row to answer, and reads a bundle as the chat default', () => {
        const bundles: ModelBundle[] = [
            { id: 'ab', members: ['a', 'b'] },
            { id: 'half', members: ['w', 'gone', 'b'] },
            { id: 'none', members: ['w', 'no-model'] },
            { id: 'a', members: ['b'] },
        ];
        // `none` has no LLM row with a model; `a` is a row's id.
        expect(chatBundles(rows, bundles).map((bundle) => bundle.id)).toEqual(['ab', 'half']);
        expect(effectiveChatChoice(rows, bundles, { chat: 'ab' })).toBe('ab');
        expect(effectiveChatChoice(rows, bundles, { chat: 'none' })).toBe('a');
        expect(effectiveChatChoice(rows, bundles, { chat: 'a' })).toBe('a');
        expect(effectiveChatChoice(rows, bundles, {})).toBe('a');
        // The captions and the subtitles never take a bundle: they read the chat's row.
        expect(effectiveCaptionRowIds(rows, { chat: 'ab' })).toEqual(['a']);
        expect(assignChat({}, 'ab')).toEqual({ chat: 'ab' });
    });
});
