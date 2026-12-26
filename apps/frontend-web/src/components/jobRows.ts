import type { UploadJob } from '../contexts/FileUploadContext';
import { uploadJobOutcome, type JobOutcome } from '../contexts/jobOutcome';

/** One row of the job widget: an upload or a delete, or a job the server runs. */
export interface JobRow {
    id: string;
    type: string;
    name: string;
    progress: number;
    outcome: JobOutcome;
    detail?: string;
    error?: string;
    cancel: () => void;
}

/** The rows drawn at once. What failed and what runs come first, so the cut falls on what is waiting or done. */
export const MAX_ROWS = 200;
const ROW_ORDER: Record<JobRow['outcome'], number> = { failed: 0, active: 1, cancelled: 2, completed: 3 };

/** The rows to draw: all of them in their order, or, past the limit, the first of the most telling. */
export const shownRows = (rows: JobRow[]): JobRow[] => {
    if (rows.length <= MAX_ROWS) return rows;
    const rank = (row: JobRow) => (row.outcome === 'active' && row.progress > 0 ? 0.5 : ROW_ORDER[row.outcome]);
    return [...rows].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_ROWS);
};

/** The widget's rows of the uploads and deletes of `FileUploadProvider`. */
export const uploadJobRows = (jobs: readonly UploadJob[], cancel: (id: string) => void, t: (key: string) => string): JobRow[] =>
    jobs.map(j => ({
        id: j.id,
        type: j.type || 'upload',
        name: j.name,
        progress: j.progress,
        outcome: uploadJobOutcome(j.status),
        detail: j.saving ? t('jobs.saving') : undefined,
        error: j.error,
        cancel: () => cancel(j.id),
    }));

/**
 * What a job the server runs says it is doing (`UserJob.stage`): a job that waits
 * on AI-Router says so in a code (`queued`, `queued:3` with how many jobs are
 * ahead, `loading` while its model loads), which the screen puts in words; any
 * other stage is the work's own word and is shown as it is.
 */
export const userJobStageText = (
    stage: string | null | undefined,
    t: (key: string, options?: Record<string, unknown>) => string,
): string | undefined => {
    if (!stage) return undefined;
    const waiting = /^queued(?::(\d+))?$/.exec(stage);
    if (waiting) return waiting[1] === undefined ? t('jobs.waitQueued') : t('jobs.waitQueuedAhead', { ahead: Number(waiting[1]) });
    if (stage === 'loading') return t('jobs.waitLoading');
    return stage;
};
