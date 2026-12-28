import { describe, expect, it } from 'vitest';
import type { TrackedJob } from '../../contexts/UserJobsContext';
import { MAX_ROWS, shownRows, userJobRows, type JobRow } from '../jobRows';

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

describe('the files a finished job row offers (feature-gaps-2026-12-28.md)', () => {
    const job = (patch: Partial<TrackedJob>): TrackedJob => ({
        id: 'j', kind: 'separation', state: 'completed', error: null, progress: 100, stage: null, created_at: 0, source_name: 'a.wav',
        outputs: [{ name: 'a (vocals).wav', uuid: null, ready: true }, { name: 'a (instrumental).wav', uuid: null, ready: true }],
        save_to_storage: false, warnings: [], adopted: true, downloaded: true, ...patch,
    });
    const downloadsOf = (patch: Partial<TrackedJob>) => userJobRows([job(patch)], () => undefined, (key) => key)[0].downloads;

    it('are each of them, for a job taken in from the list', () => {
        const downloads = downloadsOf({});
        expect(downloads?.map((file) => file.name)).toEqual(['a (vocals).wav', 'a (instrumental).wav']);
        expect(new Set(downloads?.map((file) => file.url)).size).toBe(2);
    });

    it('are none for a job this page downloads itself, one saved to a folder, one still running and a dub', () => {
        expect(downloadsOf({ adopted: false })).toBeUndefined();
        expect(downloadsOf({ save_to_storage: true })).toBeUndefined();
        expect(downloadsOf({ state: 'running' })).toBeUndefined();
        expect(downloadsOf({ kind: 'dubbing' })).toBeUndefined();
    });
});
