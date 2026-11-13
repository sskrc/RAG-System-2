import { describe, expect, it } from 'vitest';
import type { UserJob } from '../../../services/UserJobService';
import { chatJobOf, userJobSeedOf } from '../chatJobs';

const job: UserJob = {
    id: 'j1', kind: 'separation', state: 'completed', error: null, progress: 100, stage: null, created_at: 1,
    source_name: 'song.flac', outputs: [{ name: 'vocals.flac', uuid: 'u1', ready: true }, { name: 'drums.flac', uuid: null, ready: false }],
    save_to_storage: true, warnings: ['truncated'],
};

describe('a job of the app, as the chat reads it', () => {
    it('says where it goes and what it made by the chat\'s names, and nothing by the app\'s', () => {
        const read = chatJobOf(job);
        expect(read.save_to_app).toBe(true);
        expect(read.outputs).toEqual([{ name: 'vocals.flac', id: 'u1', ready: true }, { name: 'drums.flac', id: null, ready: false }]);
        expect(read).not.toHaveProperty('save_to_storage');
        expect(read.outputs[0]).not.toHaveProperty('uuid');
        expect({ ...read, outputs: [], save_to_app: undefined }).toMatchObject({ id: 'j1', kind: 'separation', state: 'completed', warnings: ['truncated'], source_name: 'song.flac' });
    });

    it('comes back from the chat as the app\'s own', () => {
        expect(userJobSeedOf(chatJobOf(job))).toEqual(job);
        // A seed says only what the chat knows: what it left out is not made up.
        expect(userJobSeedOf({ id: 'j2', kind: 'upscale' })).toEqual({ id: 'j2', kind: 'upscale' });
    });
});
