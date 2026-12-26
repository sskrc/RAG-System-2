// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.fn();
const del = vi.fn();
vi.mock('../../lib/api', async () => {
    const { apiUrl, routes } = await vi.importActual<typeof import('../../lib/api/routes')>('../../lib/api/routes');
    const { buildUploadForm } = await vi.importActual<typeof import('../../lib/api/uploadForm')>('../../lib/api/uploadForm');
    return {
        apiClient: { post: (...args: unknown[]) => post(...args), delete: (...args: unknown[]) => del(...args) },
        apiUrl,
        routes,
        buildUploadForm,
        errorMessage: (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback),
        errorStatus: (error: { status?: number }) => error?.status,
        isAbortLike: (error: { name?: string }) => error?.name === 'AbortError',
    };
});

const { FileUploadProvider } = await import('../FileUploadProvider');
const { useFileUploadGlobal } = await import('../FileUploadContext');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
type Uploads = ReturnType<typeof useFileUploadGlobal>;
let uploads: Uploads;

const Probe = ({ out }: { out: (value: Uploads) => void }) => {
    out(useFileUploadGlobal());
    return null;
};

/** A file of `size` bytes without the bytes: the provider only slices it. */
const fileOf = (name: string, size: number) => ({ name, size, slice: () => new Blob(['x']) }) as unknown as File;

const MB = 1024 * 1024;

beforeEach(() => {
    post.mockReset();
    del.mockReset();
    del.mockResolvedValue({ data: null });
    post.mockImplementation(async (url: string) => {
        if (url.includes('/upload/init')) return { data: { upload_id: 'u1' } };
        return { data: { id: 7, name: 'done' } };
    });
    host = document.createElement('div');
    root = createRoot(host);
    act(() => root.render(<FileUploadProvider><Probe out={(value) => { uploads = value; }} /></FileUploadProvider>));
});

afterEach(() => {
    act(() => root.unmount());
});

const urls = () => post.mock.calls.map(([url]) => url as string);

// shared-upload-chunks-2026-10-18.md: a share's upload is a job like a
// user's, under the share's own routes.
describe('FileUploadProvider destinations', () => {
    it('sends a share a small file in one request to its folder', async () => {
        await act(() => uploads.handleUpload([fileOf('a.txt', 5)], { kind: 'share', token: 'tok', folderUuid: 'dir-uuid' }));
        expect(urls()).toEqual(['/api/v1/public/shares/tok/upload']);
        const form = post.mock.calls[0][1] as FormData;
        expect(form.get('parent_uuid')).toBe('dir-uuid');
        expect(form.get('parent_id')).toBeNull();
        expect(uploads.jobs.map((job) => job.status)).toEqual(['completed']);
    });

    it('sends a share a large file as a session of chunks', async () => {
        await act(() => uploads.handleUpload([fileOf('big.bin', 105 * MB)], { kind: 'share', token: 'tok', folderUuid: 'dir-uuid' }));
        expect(urls()).toEqual([
            '/api/v1/public/shares/tok/upload/init',
            ...Array.from({ length: 11 }, (_, index) => `/api/v1/public/shares/tok/upload/chunk/u1?index=${index}`),
            '/api/v1/public/shares/tok/upload/finish/u1',
        ]);
        expect(post.mock.calls[0][1]).toEqual({ parent_uuid: 'dir-uuid' });
        expect(post.mock.calls.at(-1)?.[1]).toEqual({ filename: 'big.bin', parent_uuid: 'dir-uuid', total_chunks: 11, overwrite: false });
    });

    it('sends a user\'s folder its own routes', async () => {
        await act(() => uploads.handleUpload([fileOf('big.bin', 105 * MB)], { kind: 'folder', ino: 42 }));
        expect(urls()[0]).toBe('/api/fs/fs/upload/init');
        expect(post.mock.calls[0][1]).toEqual({ parent_id: 42 });
        expect(post.mock.calls.at(-1)?.[0]).toBe('/api/fs/fs/upload/finish/u1');
        expect(post.mock.calls.at(-1)?.[1]).toMatchObject({ filename: 'big.bin', parent_id: 42, total_chunks: 11 });
    });

    it('gives up the session of a chunked upload that fails, so a share gets back what it held', async () => {
        post.mockImplementation(async (url: string) => {
            if (url.includes('/upload/init')) return { data: { upload_id: 'u1' } };
            if (url.includes('index=2')) throw Object.assign(new Error('gone'), { status: 500 });
            return { data: {} };
        });
        await act(() => uploads.handleUpload([fileOf('big.bin', 105 * MB)], { kind: 'share', token: 'tok', folderUuid: 'dir-uuid' }));
        expect(urls().at(-1)).toBe('/api/v1/public/shares/tok/upload/abort/u1');
        expect(urls().some((url) => url.includes('/finish/'))).toBe(false);
        expect(uploads.jobs.map((job) => job.status)).toEqual(['error']);
    });
});

const FOLDER = { kind: 'folder', ino: 1 } as const;
const statuses = () => uploads.jobs.map((job) => job.status);
const taken = () => Object.assign(new Error('taken'), { status: 409 });
/** Requests answered by hand, in the order they were sent; an abort rejects as axios does. */
const byHand = (mock: typeof post, signalAt: number) => {
    const open: { resolve: (id?: number) => void; reject: (error: Error) => void }[] = [];
    mock.mockImplementation((...args: unknown[]) => new Promise((resolve, reject) => {
        const { signal } = args[signalAt] as { signal: AbortSignal };
        const aborted = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (signal.aborted) aborted();
        signal.addEventListener('abort', aborted);
        open.push({ resolve: (id = 7) => resolve({ data: { id, name: 'done' } }), reject });
    }));
    return open;
};
/** Starts work whose end is awaited later, inside `act`. */
const begin = async <T,>(work: () => Promise<T>): Promise<Promise<T>[]> => {
    const box: Promise<T>[] = [];
    await act(async () => { box.push(work()); });
    return box;
};

describe('FileUploadProvider cancelling and taken names (feature-review 03-06)', () => {
    it('sends nothing for a file cancelled while it waited', async () => {
        const sent = byHand(post, 2);
        const [done] = await begin(() => uploads.handleUpload([fileOf('a', 1), fileOf('b', 1)], FOLDER));
        act(() => uploads.cancelJob(uploads.jobs[1].id));
        await act(async () => { sent[0].resolve(); await done; });
        expect(post).toHaveBeenCalledTimes(1);
        expect(statuses()).toEqual(['completed', 'cancelled']);
    });

    it('skip leaves out one file, cancel the rest of the drop', async () => {
        for (const [answer, after, requests] of [['skip', 'completed', 2], ['cancel', 'cancelled', 1]] as const) {
            act(() => uploads.clearCompleted());
            post.mockReset();
            post.mockRejectedValueOnce(taken()).mockResolvedValue({ data: { id: 1, name: 'b' } });
            const [done] = await begin(() => uploads.handleUpload([fileOf('a', 1), fileOf('b', 1)], FOLDER));
            expect(uploads.conflictInfo).toMatchObject({ name: 'a', remaining: 1 });
            await act(async () => { uploads.conflictInfo?.onResolve(answer); await done; });
            expect(statuses()).toEqual(['cancelled', after]);
            expect(post).toHaveBeenCalledTimes(requests);
        }
    });

    it('asks two drops one after the other, and both end', async () => {
        post.mockRejectedValueOnce(taken()).mockRejectedValueOnce(taken()).mockResolvedValue({ data: { id: 1, name: 'x' } });
        const [first] = await begin(() => uploads.handleUpload([fileOf('a', 1)], FOLDER));
        const [second] = await begin(() => uploads.handleUpload([fileOf('b', 1)], FOLDER));
        expect(uploads.conflictInfo?.name).toBe('a');
        await act(async () => { uploads.conflictInfo?.onResolve('overwrite'); await first; });
        expect(uploads.conflictInfo?.name).toBe('b');
        await act(async () => { uploads.conflictInfo?.onResolve('skip'); await second; });
        expect(uploads.conflictInfo).toBeNull();
        expect(statuses()).toEqual(['completed', 'cancelled']);
    });

    it('cancelling everything answers the open questions', async () => {
        post.mockRejectedValue(taken());
        const [first] = await begin(() => uploads.handleUpload([fileOf('a', 1), fileOf('c', 1)], FOLDER));
        const [second] = await begin(() => uploads.handleUpload([fileOf('b', 1)], FOLDER));
        await act(async () => { uploads.cancelAllJobs(); await Promise.all([first, second]); });
        expect(uploads.conflictInfo).toBeNull();
        expect(statuses()).toEqual(['cancelled', 'cancelled', 'cancelled']);
        expect(post).toHaveBeenCalledTimes(2);
    });

    it('sends no DELETE for what was cancelled, and returns what is left', async () => {
        const sent = byHand(del, 1);
        const items = [1, 2, 3].map((id) => ({ id, name: `f${id}` }));
        const [left] = await begin(() => uploads.handleDelete(items));
        act(() => { uploads.cancelJob(uploads.jobs[1].id); uploads.cancelJob(uploads.jobs[2].id); });
        await act(async () => { sent[0].resolve(); await left; });
        expect(del).toHaveBeenCalledTimes(1);
        expect((await left).map((item) => item.id)).toEqual([2, 3]);
        expect(statuses()).toEqual(['completed', 'cancelled', 'cancelled']);
    });

    it('goes on after a refused delete and keeps its reason', async () => {
        del.mockRejectedValueOnce(new Error('no permission'));
        let left: { id: number }[] = [];
        await act(async () => { left = await uploads.handleDelete([{ id: 1, name: 'a' }, { id: 2, name: 'b' }], (item) => `/x/${item.id}`); });
        expect(del.mock.calls.map(([url]) => url)).toEqual(['/x/1', '/x/2']);
        expect(left.map((item) => item.id)).toEqual([1]);
        expect(uploads.jobs.map((job) => job.error)).toEqual(['no permission', undefined]);
    });
});

describe('FileUploadProvider progress (feature-review 13)', () => {
    it('counts bytes, and is not done before the finish is answered', async () => {
        let finish: (() => void) | undefined;
        const seen: number[] = [];
        post.mockImplementation((url: string, body: unknown, config: { onUploadProgress?: (event: { loaded: number; total: number }) => void }) => {
            if (url.includes('/init')) return Promise.resolve({ data: { upload_id: 'u1' } });
            if (url.includes('/finish/')) return new Promise((resolve) => { finish = () => resolve({ data: { id: 1, name: 'big' } }); });
            seen.push(uploads.jobs[0]?.progress ?? 0);
            return Promise.resolve({ data: { body, config } });
        });
        const [done] = await begin(() => uploads.handleUpload([fileOf('big', 101 * MB)], FOLDER));
        await vi.waitFor(() => expect(finish).toBeDefined());
        // The rows are drawn at most once in 100 ms.
        await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 120); }); });
        // Ten chunks of 10 MiB are 100 of 101 MiB; the last one is 1 MiB.
        expect(uploads.jobs[0]).toMatchObject({ status: 'uploading', progress: 99, saving: true });
        await act(async () => { finish?.(); await done; });
        expect(uploads.jobs[0]).toMatchObject({ status: 'completed', progress: 100 });
        expect(Math.max(...seen)).toBeLessThanOrEqual(99);
    });

    it('a refused finish is a failure, not done', async () => {
        post.mockImplementation(async (url: string) => {
            if (url.includes('/init')) return { data: { upload_id: 'u1' } };
            if (url.includes('/finish/')) throw new Error('disk full');
            return { data: {} };
        });
        await act(() => uploads.handleUpload([fileOf('big', 101 * MB)], FOLDER));
        expect(uploads.jobs[0]).toMatchObject({ status: 'error', error: 'disk full' });
    });
});
