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

/** The widget's rows of the uploads and deletes of `FileUploadProvider`. */
export const uploadJobRows = (jobs: UploadJob[], cancel: (id: string) => void): JobRow[] =>
    jobs.map(j => ({
        id: j.id,
        type: j.type || 'upload',
        name: j.name,
        progress: j.progress,
        outcome: uploadJobOutcome(j.status),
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
