import { errorStatus } from '../lib/api';
import { getStatusString } from '../services/ConversionService';
import type { UploadJob } from './FileUploadContext';

/**
 * Where a job in the transfer widget stands, whichever provider owns it.
 *
 * Uploads and deletes spell their states in lower case; conversion and
 * upscale jobs use the server's `Pending` / `Running` / ... or `{ Failed }`.
 * The widget used to count only the active ones, so a failure looked the same
 * as a success: "all tasks complete", then gone after 3 s (PA-196).
 */
export type JobOutcome = 'active' | 'completed' | 'failed' | 'cancelled';

export const uploadJobOutcome = (status: UploadJob['status']): JobOutcome => {
    switch (status) {
        case 'pending':
        case 'uploading':
        case 'deleting':
            return 'active';
        case 'completed':
            return 'completed';
        case 'cancelled':
            return 'cancelled';
        default:
            return 'failed';
    }
};

export const serverJobOutcome = (status: unknown): JobOutcome => {
    switch (getStatusString(status)) {
        case 'Pending':
        case 'Running':
            return 'active';
        case 'Completed':
            return 'completed';
        case 'Cancelled':
            return 'cancelled';
        default:
            return 'failed';
    }
};

/** Drop the jobs that succeeded; keep the same array when there are none, so nothing re-renders. */
export const withoutSucceeded = <T>(jobs: T[], outcome: (job: T) => JobOutcome): T[] => {
    const next = jobs.filter((job) => outcome(job) !== 'completed');
    return next.length === jobs.length ? jobs : next;
};

/**
 * What a failed status poll means for a conversion job.
 *
 * 404 is a job the backend no longer has (it restarted, or the job expired)
 * and 403 is conversion switched off: neither will ever answer differently,
 * so the job ends there. Before, every failure was only logged, the job stayed
 * Pending and the 1 s poll ran until reload (PA-245). Anything else — the
 * network, a 5xx — is worth asking again, later.
 */
export const pollFailureIsFinal = (error: unknown): boolean => {
    const status = errorStatus(error);
    return status === 404 || status === 403;
};

/** Wait before the next poll after `failures` failed polls in a row: 2 s, 4 s, 8 s ... at most 30 s. */
export const pollRetryDelayMs = (failures: number): number => Math.min(1000 * 2 ** failures, 30_000);
