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
