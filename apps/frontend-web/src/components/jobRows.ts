import type { UploadJob } from '../contexts/FileUploadContext';
import { uploadJobOutcome, userJobOutcome, type JobOutcome } from '../contexts/jobOutcome';
import { awaitsDownload, type TrackedJob } from '../contexts/UserJobsContext';
import { jobDownloadUrl } from '../services/UserJobService';

/** One row of the job widget: an upload or a delete, or a job the server runs. */
export interface JobRow {
    id: string;
    type: string;
    name: string;
    progress: number;
    outcome: JobOutcome;
    detail?: string;
    error?: string;
    /** The files of a finished job that nothing downloaded: the row offers them, and stays until the user clears it. */
    downloads?: Array<{ name: string; url: string }>;
    cancel: () => void;
}

/** The rows drawn at once. What failed and what runs come first, so the cut falls on what is waiting or done. */
export const MAX_ROWS = 200;
const ROW_ORDER: Record<JobRow['outcome'], number> = { failed: 0, active: 1, cancelled: 2, completed: 3 };

/** The rows to draw: all of them in their order, or, past the limit, the first of the most telling. */
export const shownRows = (rows: JobRow[]): JobRow[] => {
    if (rows.length <= MAX_ROWS) return rows;
    const rank = (row: JobRow) => ((row.outcome === 'active' && row.progress > 0) || row.downloads ? 0.5 : ROW_ORDER[row.outcome]);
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

/** The widget's rows of the jobs of `UserJobsProvider` (conversions, upscales). */
export const userJobRows = (
    jobs: readonly TrackedJob[],
    cancel: (id: string) => void,
    t: (key: string, options?: Record<string, unknown>) => string,
): JobRow[] =>
    jobs.map((j) => ({
        id: j.id,
        type: j.kind,
        // A dub has a file for each minute: it is named by its film.
        name: j.kind === 'dubbing' ? j.source_name || '' : j.outputs.map((output) => output.name).join(', ') || j.source_name || '',
        progress: j.progress,
        outcome: userJobOutcome(j.state),
        detail: userJobStageText(j.stage, t),
        error: j.error ?? undefined,
        downloads: awaitsDownload(j) ? j.outputs.map((output, index) => ({ name: output.name, url: jobDownloadUrl(j.id, index) })) : undefined,
        cancel: () => cancel(j.id),
    }));
