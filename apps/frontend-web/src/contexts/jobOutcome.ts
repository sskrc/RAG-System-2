import { errorStatus } from '../lib/api';
import type { JobState } from '../services/UserJobService';
import type { UploadJob } from './FileUploadContext';

/**
 * Where a job in the transfer widget stands, whichever provider owns it.
 *
 * Uploads and deletes spell their states their own way; the jobs a user
 * waits for (conversions, upscales) carry the server's `state`. The widget
 * used to count only the active ones, so a failure looked the same as a
 * success: "all tasks complete", then gone after 3 s (PA-196).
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

export const userJobOutcome = (state: JobState): JobOutcome => {
    switch (state) {
        case 'pending':
        case 'running':
            return 'active';
        case 'completed':
            return 'completed';
        case 'cancelled':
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
 * What a failed request for a job means.
 *
 * 404 is a job the backend no longer has (it restarted, or the job expired)
 * and 403 is a request it will never answer: neither will ever answer
 * differently, so the job ends there (PA-245). Anything else — the network,
 * a 5xx — is worth asking again, later.
 */
export const pollFailureIsFinal = (error: unknown): boolean => {
    const status = errorStatus(error);
    return status === 404 || status === 403;
};

/** Wait before the next try after `failures` failed ones in a row: 2 s, 4 s, 8 s ... at most 30 s. */
export const pollRetryDelayMs = (failures: number): number => Math.min(1000 * 2 ** failures, 30_000);
