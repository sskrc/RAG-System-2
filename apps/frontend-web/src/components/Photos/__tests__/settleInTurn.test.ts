import { describe, expect, it } from 'vitest';
import { settleInTurn } from '../utils/useDuplicateDelete';

describe('settleInTurn (feature-review 07)', () => {
    it('goes on past a refusal and says which is which', async () => {
        const { done, failed } = await settleInTurn([1, 2, 3], 2, async (item) => {
            if (item === 2) throw new Error('refused');
        });
        expect(done).toEqual([1, 3]);
        expect(failed.map(({ item }) => item)).toEqual([2]);
    });

    it('never runs more than the limit at once', async () => {
        let running = 0;
        let most = 0;
        const { done } = await settleInTurn(Array.from({ length: 50 }, (_, i) => i), 4, async () => {
            most = Math.max(most, ++running);
            await Promise.resolve();
            running -= 1;
        });
        expect(done).toHaveLength(50);
        expect(most).toBe(4);
    });
});
