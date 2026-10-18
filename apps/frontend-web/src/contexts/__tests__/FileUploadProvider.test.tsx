// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileUploadContextType } from '../FileUploadContext';

const post = vi.fn();
vi.mock('../../lib/api', async () => {
    const { apiUrl, routes } = await vi.importActual<typeof import('../../lib/api/routes')>('../../lib/api/routes');
    const { buildUploadForm } = await vi.importActual<typeof import('../../lib/api/uploadForm')>('../../lib/api/uploadForm');
    return {
        apiClient: { post: (...args: unknown[]) => post(...args), delete: vi.fn() },
        apiUrl,
        routes,
        buildUploadForm,
        errorStatus: (error: { status?: number }) => error?.status,
        isAbortLike: (error: { name?: string }) => error?.name === 'AbortError',
    };
});

const { FileUploadProvider } = await import('../FileUploadProvider');
const { useFileUploadGlobal } = await import('../FileUploadContext');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
let uploads: FileUploadContextType;

const Probe = ({ out }: { out: (value: FileUploadContextType) => void }) => {
    out(useFileUploadGlobal());
    return null;
};

/** A file of `size` bytes without the bytes: the provider only slices it. */
const fileOf = (name: string, size: number) => ({ name, size, slice: () => new Blob(['x']) }) as unknown as File;

const MB = 1024 * 1024;

beforeEach(() => {
    post.mockReset();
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
