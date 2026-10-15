import { describe, expect, it } from 'vitest';
import { chatJobId, pendingConversionJob, pendingImageUpscaleJob } from '../useChatJobs';

describe('chat jobs', () => {
    it('reads the id under either name', () => {
        expect(chatJobId({ job_id: ' j1 ' })).toBe('j1');
        expect(chatJobId({ id: 'j2' })).toBe('j2');
        expect(chatJobId({})).toBe('');
    });

    it('reads an upscale from the tool event and from the executed operation alike', () => {
        const fromEvent = pendingImageUpscaleJob({ job_id: 'u1', source_path: '/a.png', source_uuid: 'x', output_filename: 'a_x4.png', scale: 4, model_id: 'm' });
        const fromOperation = pendingImageUpscaleJob({ id: 'u1', source: '/a.png', source_uuid: 'x', output_filename: 'a_x4.png', scale: 4, model_id: 'm', events_url: '/e' });
        expect(fromEvent).toMatchObject({ id: 'u1', source: '/a.png', target: 'a_x4.png', scale: 4, status: 'Pending', save_to_storage: true, stage: 'queued' });
        expect(fromOperation).toMatchObject({ id: 'u1', source: '/a.png', target: 'a_x4.png', events_url: '/e' });
        expect(pendingImageUpscaleJob({ id: 'u2', save_to_storage: false }).save_to_storage).toBe(false);
    });

    it('names a conversion by its source and target', () => {
        expect(pendingConversionJob({ job_id: 'c1', source_path: '/v.mov', target_format: 'mp4' })).toMatchObject({
            id: 'c1',
            source: '/v.mov',
            target: 'mp4',
            output_filename: '/v.mov -> MP4',
            status: 'Pending',
        });
        expect(pendingConversionJob({ job_id: 'c2', target_format: 'mp3' }).output_filename).toBeNull();
    });
});
