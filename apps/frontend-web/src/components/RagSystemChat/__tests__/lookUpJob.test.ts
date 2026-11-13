import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../lib/api';
import type { UserJob } from '@sskrc/ai-router-types/userJobs';

const getJob = vi.fn<(id: string) => Promise<UserJob>>();
vi.mock('../../../services/UserJobService', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../services/UserJobService')>()),
    getJob: (id: string) => getJob(id),
}));

const { lookUpJob } = await import('../useRagChatHost');

beforeEach(() => {
    getJob.mockReset();
});

// PA-245: a job the server no longer has (404) or will never answer for
// (403) is over; the network or a 5xx is worth asking again about.
describe('lookUpJob', () => {
    it('answers the job the server has', async () => {
        const job = { id: 'j1', state: 'running', save_to_storage: true, outputs: [{ name: 'a.png', uuid: 'u1', ready: true }] } as UserJob;
        getJob.mockResolvedValue(job);
        // As the chat reads a job: where it goes and what it made, by the chat's names.
        await expect(lookUpJob('j1')).resolves.toEqual({ id: 'j1', state: 'running', save_to_app: true, outputs: [{ name: 'a.png', id: 'u1', ready: true }] });
    });

    it('answers "gone" for a job that is not there and one that is not the user\'s', async () => {
        getJob.mockRejectedValueOnce(new ApiError({ kind: 'client', status: 404, message: 'Job not found' }));
        await expect(lookUpJob('j1')).resolves.toBe('gone');
        getJob.mockRejectedValueOnce(new ApiError({ kind: 'client', status: 403, message: 'Forbidden' }));
        await expect(lookUpJob('j2')).resolves.toBe('gone');
    });

    it('rejects for a failure worth asking again about', async () => {
        const offline = new ApiError({ kind: 'network', message: 'offline' });
        getJob.mockRejectedValue(offline);
        await expect(lookUpJob('j1')).rejects.toBe(offline);
    });
});
