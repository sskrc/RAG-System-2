// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { UploadJob } from '../FileUploadContext';
import { createUploadJobStore } from '../uploadJobStore';

// What starts a job and what draws the jobs read them apart (project-review-fixes-2026-12-26.md): a step of an upload
// drew the explorer's whole frame, and each step went through every row of the drop.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const post = vi.fn();
vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), apiClient: { post: (...args: unknown[]) => post(...args) } }));
vi.mock('../../services/UserJobService', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../services/UserJobService')>()), listJobs: async () => [] }));
vi.mock('../../lib/userNews', () => ({ watchUserNews: () => () => undefined }));
vi.mock('../../hooks/useReconnectingEventSource', () => ({ useReconnectingEventSource: () => undefined }));

const { FileUploadProvider } = await import('../FileUploadProvider');
const { useFileUploadActions, useUploadJobs } = await import('../FileUploadContext');
const { UserJobsProvider } = await import('../UserJobsProvider');
const { useUserJobActions, useUserJobs } = await import('../UserJobsContext');

const upload = (id: string): UploadJob => ({ id, name: id, type: 'upload', progress: 0, status: 'pending' });

describe('the contexts of the jobs', () => {
    it('draw what only uploads or starts a job once, however far the jobs go', async () => {
        const seen = { uploadActions: 0, uploads: [] as number[], jobActions: 0, jobs: [] as number[] };
        const hold: { upload?: ReturnType<typeof useFileUploadActions>; jobs?: ReturnType<typeof useUserJobActions> } = {};
        const Starts = ({ out }: { out: (upload: ReturnType<typeof useFileUploadActions>, jobs: ReturnType<typeof useUserJobActions>) => void }) => {
            out(useFileUploadActions(), useUserJobActions());
            return null;
        };
        const Draws = ({ out }: { out: (uploads: number, jobs: number) => void }) => {
            out(useUploadJobs().length, useUserJobs().jobs.length);
            return null;
        };
        post.mockResolvedValue({ data: { id: 1, name: 'a' } });
        const root = createRoot(document.createElement('div'));
        await act(async () => root.render(
            <UserJobsProvider><FileUploadProvider>
                <Starts out={(a, b) => { seen.uploadActions += 1; hold.upload = a; hold.jobs = b; }} />
                <Draws out={(a, b) => { seen.uploads.push(a); seen.jobs.push(b); }} />
            </FileUploadProvider></UserJobsProvider>,
        ));
        await act(async () => {
            await hold.upload!.handleUpload([new File(['x'], 'a.txt'), new File(['y'], 'b.txt')], { kind: 'folder', ino: 1 });
            hold.jobs!.track({ id: 'j', kind: 'conversion' });
        });
        expect(seen.uploads.at(-1)).toBe(2);
        expect(seen.jobs.at(-1)).toBe(1);
        expect(seen.uploadActions).toBe(1);
        act(() => root.unmount());
    });
});

describe('the store of the uploads', () => {
    it('gathers the steps of the uploads for its readers, and shows what the user does at once', () => {
        vi.useFakeTimers();
        try {
            const store = createUploadJobStore();
            const heard = vi.fn();
            store.subscribe(heard);
            store.add([upload('a'), upload('b')]);
            expect(heard).toHaveBeenCalledTimes(1);
            const before = store.shown();
            for (let progress = 1; progress <= 50; progress += 1) store.update('a', { status: 'uploading', progress });
            expect(heard).toHaveBeenCalledTimes(1);
            expect(store.shown()).toBe(before);
            expect(store.get('a')?.progress).toBe(50);
            vi.advanceTimersByTime(100);
            expect(heard).toHaveBeenCalledTimes(2);
            expect(store.shown().map((job) => job.progress)).toEqual([50, 0]);
            // What a reader was given is not written to, and a row that did not change is the same one.
            expect(before.map((job) => job.progress)).toEqual([0, 0]);
            expect(store.shown()[1]).toBe(before[1]);
            store.cancel('a');
            expect(store.shown()[0].status).toBe('cancelled');
            store.update('a', { status: 'completed' });
            vi.advanceTimersByTime(100);
            expect(store.shown()[0].status).toBe('cancelled');
            store.retain((job) => job.status !== 'cancelled');
            store.update('b', { progress: 5 });
            store.flush();
            expect(store.shown()).toEqual([{ ...upload('b'), progress: 5 }]);
        } finally {
            vi.useRealTimers();
        }
    });
});
