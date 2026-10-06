import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { APPROVED_RESULT_CHARS, buildOperationFollowUpText } from '../operationFollowUp';

/** Echoes the result line's text, so the test reads what the model gets. */
const t = ((key: string, options?: Record<string, unknown>) => (
    key === 'chat.prompts.operationResult' ? `RESULT<<${String(options?.detail ?? '')}>>` : key
)) as unknown as TFunction;

const resultLine = (text: string) => text.match(/RESULT<<([\s\S]*)>>/)?.[1] ?? '';

describe('buildOperationFollowUpText', () => {
    const card = { kind: 'yt_dlp_search', preview: { summary: 'yt-dlp で検索します: ytsearch5:cats' } };

    // security-review-2026-10-06.md SR-4: a lookup is a card now, and what it
    // found reaches the model through this text. 700 characters cut a list
    // of search candidates to its first few.
    it('passes an approved result on with the room the in-turn path gives it', () => {
        const candidates = Array.from({ length: 20 }, (_, index) => `${index + 1}. title ${index} - https://example.com/watch?v=${index}`).join('\n');
        expect(candidates.length).toBeGreaterThan(700);
        expect(candidates.length).toBeLessThan(APPROVED_RESULT_CHARS);
        expect(resultLine(buildOperationFollowUpText(t, card, 'approved', candidates))).toBe(candidates);

        const long = 'x'.repeat(APPROVED_RESULT_CHARS + 50);
        expect(resultLine(buildOperationFollowUpText(t, card, 'approved', long))).toBe(`${'x'.repeat(APPROVED_RESULT_CHARS)}…`);
    });

    it('keeps an error short', () => {
        const error = 'e'.repeat(2_000);
        expect(resultLine(buildOperationFollowUpText(t, card, 'error', error))).toBe(`${'e'.repeat(700)}…`);
    });
});
