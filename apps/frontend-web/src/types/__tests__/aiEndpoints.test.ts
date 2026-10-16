import { describe, expect, it } from 'vitest';
import { parseAiEndpoints } from '../config';

describe('parseAiEndpoints', () => {
    // Dropping a field here wipes it on the next unrelated save of the form.
    it('keeps a row’s stated context length through a round trip', () => {
        const rows = parseAiEndpoints(JSON.stringify([
            { service: 'openai', url: 'https://x/v1', group: 'cloud', model: 'm', context_length: 128000 },
            { service: 'openai', url: 'https://y/v1', group: 'cloud', model: 'n', context_length: 0 },
            { service: 'openai', url: 'https://z/v1', group: 'cloud', model: 'o', context_length: '8k' },
        ]));
        expect(rows[0].context_length).toBe(128000);
        expect(rows[1].context_length).toBeUndefined();
        expect(rows[2].context_length).toBeUndefined();
        expect(parseAiEndpoints(JSON.stringify(rows))[0].context_length).toBe(128000);
    });

    // security-review-fixes-2026-10-06.md SR-25: a row's "confirm reads" choice
    // survives an unrelated save, and "auto" (absent) stays absent.
    it('keeps a row’s confirm_reads choice through a round trip', () => {
        const rows = parseAiEndpoints(JSON.stringify([
            { service: 'ollama', url: 'http://100.119.12.1:11434', group: 'remote1', model: 'm', confirm_reads: false },
            { service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', model: 'n', confirm_reads: true },
            { service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', model: 'o' },
            { service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', model: 'p', confirm_reads: 'yes' },
        ]));
        expect(rows.map((row) => row.confirm_reads)).toEqual([false, true, undefined, undefined]);
        const again = parseAiEndpoints(JSON.stringify(rows));
        expect(again.map((row) => row.confirm_reads)).toEqual([false, true, undefined, undefined]);
        expect('confirm_reads' in again[2]).toBe(false);
    });
});
