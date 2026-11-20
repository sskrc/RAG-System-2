import { describe, expect, it } from 'vitest';
import { userJobStageText } from './jobRows';

// The key is the answer: what a language file turns it into is the locale test's.
const t = (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key);

describe('what a job the server runs says it is doing', () => {
    it('puts the codes of a job that waits in words: its turn, with how many are ahead, and its model loading', () => {
        expect(userJobStageText('queued', t)).toBe('jobs.waitQueued');
        expect(userJobStageText('queued:3', t)).toBe('jobs.waitQueuedAhead {"ahead":3}');
        expect(userJobStageText('queued:0', t)).toBe('jobs.waitQueuedAhead {"ahead":0}');
        expect(userJobStageText('loading', t)).toBe('jobs.waitLoading');
    });

    it("shows the work's own word as it is, and nothing for none", () => {
        expect(userJobStageText('separating 1/3', t)).toBe('separating 1/3');
        expect(userJobStageText('loading input', t)).toBe('loading input');
        expect(userJobStageText(null, t)).toBeUndefined();
        expect(userJobStageText(undefined, t)).toBeUndefined();
        expect(userJobStageText('', t)).toBeUndefined();
    });
});
