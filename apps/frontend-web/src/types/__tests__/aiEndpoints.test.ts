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
});
