// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../lib/api';
import { ConversionContext } from '../../../contexts/ConversionContext';
import type { ConversionContextType } from '../../../contexts/ConversionContext';
import type { ConversionJob } from '../../../services/ConversionService';
import { conversionJobIdsIn, useConversionJobRows } from '../useConversionJobRows';
import type { ConversionJobRow } from '../useConversionJobRows';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const getJobStatus = vi.fn<(id: string) => Promise<ConversionJob>>();
vi.mock('../../../services/ConversionService', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../services/ConversionService')>()),
    getJobStatus: (id: string) => getJobStatus(id),
}));

const job = (id: string, status: ConversionJob['status'], progress = 0): ConversionJob => ({
    id,
    source: '/v/a.mov',
    target: 'mp4',
    status,
    progress,
    created_at: 0,
    output_uuid: null,
    output_filename: null,
    parent_ino: null,
    save_to_storage: true,
});

/** The hook under a fake transfer widget whose job list the test sets. */
const mount = () => {
    const registerJob = vi.fn();
    const seen: { rowFor: (id: string) => ConversionJobRow; lookUp: (ids: string[]) => void } = {
        rowFor: () => ({ kind: 'unknown' }),
        lookUp: () => {},
    };
    const Probe = () => {
        const rows = useConversionJobRows();
        useEffect(() => {
            seen.rowFor = rows.rowFor;
            seen.lookUp = rows.lookUp;
        });
        return null;
    };
    const host = document.createElement('div');
    const root = createRoot(host);
    const render = (jobs: ConversionJob[]) => act(() => root.render(
        <ConversionContext.Provider value={{ jobs, registerJob } as unknown as ConversionContextType}>
            <Probe />
        </ConversionContext.Provider>,
    ));
    return { seen, render, registerJob };
};

beforeEach(() => {
    getJobStatus.mockReset();
});

describe('useConversionJobRows (PA-287)', () => {
    it('keeps a finished job after the widget lets it go', () => {
        const { seen, render } = mount();
        render([job('j1', 'Running', 40)]);
        expect(seen.rowFor('j1')).toEqual({ kind: 'known', status: 'Running', progress: 40 });
        render([job('j1', 'Completed', 100)]);
        // Three seconds later the widget clears the succeeded job.
        render([]);
        expect(seen.rowFor('j1')).toEqual({ kind: 'known', status: 'Completed', progress: 100 });
    });

    it('asks the server once about the jobs of a conversation opened again', async () => {
        const { seen, render, registerJob } = mount();
        render([]);
        getJobStatus.mockImplementation(async (id) => {
            if (id === 'done') return job('done', 'Completed', 100);
            if (id === 'failed') return job('failed', { Failed: 'codec' });
            if (id === 'running') return job('running', 'Running', 10);
            if (id === 'gone') throw new ApiError({ kind: 'client', status: 404, message: 'Job not found' });
            throw new ApiError({ kind: 'network', message: 'offline' });
        });
        expect(seen.rowFor('done')).toEqual({ kind: 'unknown' });
        await act(async () => {
            seen.lookUp(['done', 'failed', 'running', 'gone', 'offline']);
            await Promise.resolve();
        });
        expect(seen.rowFor('done')).toEqual({ kind: 'known', status: 'Completed', progress: 100 });
        expect(seen.rowFor('failed')).toEqual({ kind: 'known', status: 'Failed', progress: 0 });
        expect(seen.rowFor('gone')).toEqual({ kind: 'gone' });
        // Still running: handed to the widget, which polls it.
        expect(registerJob).toHaveBeenCalledWith(expect.objectContaining({ id: 'running' }));
        expect(seen.rowFor('offline')).toEqual({ kind: 'unknown' });

        await act(async () => {
            seen.lookUp(['done', 'offline']);
            await Promise.resolve();
        });
        // Answered jobs are not asked again; a failed request is.
        expect(getJobStatus.mock.calls.map(([id]) => id)).toEqual(['done', 'failed', 'running', 'gone', 'offline', 'offline']);
    });

    it('collects the job ids of the tool cards', () => {
        expect(conversionJobIdsIn([
            { role: 'user', content: 'convert' },
            { role: 'assistant', content: '', toolTrace: [
                { type: 'tool_result', tool: 'ffmpeg_convert', jobs: [{ job_id: 'a' }, { id: 'b' }, { job_id: '' }] },
                { type: 'tool_result', tool: 'grep' },
            ] },
            { role: 'assistant', content: '', toolTrace: [{ type: 'tool_result', tool: 'ffmpeg_convert', jobs: [{ job_id: 'a' }] }] },
        ])).toEqual(['a', 'b']);
    });
});
