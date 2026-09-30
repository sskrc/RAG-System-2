import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import {
    pollFailureIsFinal,
    pollRetryDelayMs,
    serverJobOutcome,
    uploadJobOutcome,
    withoutSucceeded,
} from '../jobOutcome';

describe('job outcomes', () => {
    it('count an upload error and a server-side failure as failed, not as done (PA-196)', () => {
        expect(uploadJobOutcome('error')).toBe('failed');
        expect(uploadJobOutcome('completed')).toBe('completed');
        expect(uploadJobOutcome('cancelled')).toBe('cancelled');
        expect(uploadJobOutcome('deleting')).toBe('active');
        expect(serverJobOutcome({ Failed: 'ffmpeg exited 1' })).toBe('failed');
        expect(serverJobOutcome('Failed')).toBe('failed');
        expect(serverJobOutcome('Completed')).toBe('completed');
        expect(serverJobOutcome('Running')).toBe('active');
        expect(serverJobOutcome('Cancelled')).toBe('cancelled');
    });

    it('clear only the successes, and keep the same array when there are none', () => {
        const jobs = [{ s: 'completed' }, { s: 'error' }, { s: 'cancelled' }] as const;
        const outcome = (job: { s: 'completed' | 'error' | 'cancelled' }) => uploadJobOutcome(job.s);
        expect(withoutSucceeded([...jobs], outcome).map((j) => j.s)).toEqual(['error', 'cancelled']);
        const noSuccess = [jobs[1], jobs[2]];
        expect(withoutSucceeded(noSuccess, outcome)).toBe(noSuccess);
    });
});

describe('conversion polling', () => {
    it('ends the job on 404 and 403, and keeps asking after a network or server failure (PA-245)', () => {
        expect(pollFailureIsFinal(new ApiError({ kind: 'client', status: 404, message: 'Job not found' }))).toBe(true);
        expect(pollFailureIsFinal(new ApiError({ kind: 'auth', status: 403, message: 'disabled' }))).toBe(true);
        expect(pollFailureIsFinal(new ApiError({ kind: 'network', message: 'Network Error' }))).toBe(false);
        expect(pollFailureIsFinal(new ApiError({ kind: 'server', status: 502, message: 'Bad Gateway' }))).toBe(false);
    });

    it('backs off to at most 30 s', () => {
        expect(pollRetryDelayMs(1)).toBe(2000);
        expect(pollRetryDelayMs(2)).toBe(4000);
        expect(pollRetryDelayMs(10)).toBe(30_000);
    });
});
