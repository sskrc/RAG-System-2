import { describe, expect, it } from 'vitest';
import { MAX_ROWS, shownRows, type JobRow } from '../jobRows';

const row = (id: number, outcome: JobRow['outcome'], progress = 0): JobRow => ({
    id: String(id), type: 'upload', name: `f${id}`, progress, outcome, cancel: () => undefined,
});

describe('shownRows (feature-review 14)', () => {
    it('draws a short list as it is', () => {
        const rows = [row(1, 'completed'), row(2, 'failed')];
        expect(shownRows(rows)).toBe(rows);
    });

    it('never cuts a failure or the running one off a list of ten thousand', () => {
        const rows = Array.from({ length: 10_000 }, (_, id) => row(id, id < 5_000 ? 'completed' : 'active'));
        rows[4_000] = row(4_000, 'failed');
        rows[9_999] = row(9_999, 'active', 40);
        const shown = shownRows(rows);
        expect(shown).toHaveLength(MAX_ROWS);
        expect(shown[0].id).toBe('4000');
        expect(shown[1].id).toBe('9999');
    });
});
