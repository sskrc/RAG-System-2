import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { apiClient, buildUploadForm, errorMessage, errorStatus, isAbortLike, apiUrl, routes } from '../lib/api';
import type { Inode } from '../types';
import { randomUUID } from '../utils/randomId';
import { UPLOAD_DIRS_MAX_PATHS, chunked } from '../hooks/batchCopy';
import {
    FileUploadActionsContext,
    UploadConflictContext,
    UploadJobStoreContext,
    type ConflictInfo,
    type ConflictResolution,
    type DeletableItem,
    type FileWithOrWithoutPath,
    type UploadDestination,
    type UploadJob,
} from './FileUploadContext';
import { uploadJobOutcome } from './jobOutcome';
import { createUploadJobStore } from './uploadJobStore';

/** A file past this goes in chunks: its progress is the chunks', and it may pass what one request takes. */
const CHUNKED_ABOVE = 100 * 1024 * 1024;
const CHUNK_SIZE = 10 * 1024 * 1024;

/**
 * The requests of one destination: a small file in one request, a large one
 * as a session of chunks. A user's folder and a share's folder take the same
 * session (init, chunks, finish, abort) under their own roots.
 */
interface UploadTransport {
    single: (file: File, overwrite: boolean, path?: string) => { url: string; form: FormData };
    init: () => { url: string; body: object };
    chunk: (uploadId: string, index: number) => string;
    finish: (uploadId: string, file: File, totalChunks: number, overwrite: boolean, path?: string) => { url: string; body: object };
    abort: (uploadId: string) => string;
}

const transportFor = (destination: UploadDestination): UploadTransport => {
    if (destination.kind === 'folder') {
        const parentId = destination.ino;
        return {
            single: (file, overwrite, path) => ({ url: apiUrl(routes.upload), form: buildUploadForm({ parentId, path, overwrite, file }) }),
            init: () => ({ url: apiUrl(routes.uploadInit), body: { parent_id: parentId } }),
            chunk: (uploadId, index) => apiUrl(routes.uploadChunk, { upload_id: uploadId }, { query: { index } }),
            finish: (uploadId, file, totalChunks, overwrite, path) => ({
                url: apiUrl(routes.uploadFinish, { upload_id: uploadId }),
                body: { filename: file.name, parent_id: parentId, total_chunks: totalChunks, overwrite, path },
            }),
            abort: (uploadId) => apiUrl(routes.uploadAbort, { upload_id: uploadId }),
        };
    }
    const { token, folderUuid } = destination;
    return {
        single: (file, overwrite) => ({ url: apiUrl(routes.shareUpload, { token }), form: buildUploadForm({ parentUuid: folderUuid, overwrite, file }) }),
        init: () => ({ url: apiUrl(routes.shareUploadInit, { token }), body: { parent_uuid: folderUuid } }),
        chunk: (uploadId, index) => apiUrl(routes.shareUploadChunk, { token, upload_id: uploadId }, { query: { index } }),
        finish: (uploadId, file, totalChunks, overwrite) => ({
            url: apiUrl(routes.shareUploadFinish, { token, upload_id: uploadId }),
            body: { filename: file.name, parent_uuid: folderUuid, total_chunks: totalChunks, overwrite },
        }),
        abort: (uploadId) => apiUrl(routes.shareUploadAbort, { token, upload_id: uploadId }),
    };
};

/** Why a request failed, for its row: the server's own words, else the status line. */
const failureReason = (err: unknown): string => errorMessage(err, err instanceof Error ? err.message : String(err));

const ownInodeUrl = (item: DeletableItem) => apiUrl(routes.inode, { ino: item.id });

export const FileUploadProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [store] = useState(createUploadJobStore);
    useEffect(() => store.stop, [store]);
    // The questions waiting for an answer, asked one at a time: two drops can
    // both meet a taken name, and each waits for its own answer.
    const [conflicts, setConflicts] = useState<ConflictInfo[]>([]);

    const updateJob = store.update;

    const clearCompleted = useCallback(() => store.retain((job) => uploadJobOutcome(job.status) === 'active'), [store]);

    const clearSucceeded = useCallback(() => store.retain((job) => uploadJobOutcome(job.status) !== 'completed'), [store]);

    // What cancels each unfinished job. The loops below read the signals, not
    // the state: whether React has run an updater yet says nothing about
    // whether the user has cancelled.
    const controllersRef = useRef(new Map<string, AbortController>());

    /** Lists `prepared` as waiting; each can be cancelled from now until it is `released`. */
    const register = useCallback((prepared: { id: string; name: string; type: UploadJob['type']; controller: AbortController }[]) => {
        for (const { id, controller } of prepared) controllersRef.current.set(id, controller);
        store.add(prepared.map(({ id, name, type }) => ({ id, name, type, progress: 0, status: 'pending' })));
    }, [store]);

    const release = useCallback((id: string) => {
        controllersRef.current.delete(id);
        // The last one's end is shown now, not at the next turn of the clock.
        if (controllersRef.current.size === 0) store.flush();
    }, [store]);

    /** Asks about a taken name. Cancelling the job answers for it: skip. */
    const askConflict = useCallback((id: string, name: string, remaining: number, signal: AbortSignal) => new Promise<ConflictResolution>((resolve) => {
        const settle = (action: ConflictResolution) => {
            signal.removeEventListener('abort', onAbort);
            setConflicts(prev => prev.filter(conflict => conflict.id !== id));
            resolve(action);
        };
        const onAbort = () => settle('skip');
        if (signal.aborted) {
            resolve('skip');
            return;
        }
        signal.addEventListener('abort', onAbort);
        setConflicts(prev => [...prev, { id, name, remaining, onResolve: settle }]);
    }), []);

    const cancelJob = useCallback((id: string) => {
        controllersRef.current.get(id)?.abort();
        store.cancel(id);
    }, [store]);

    const cancelAllJobs = useCallback(() => {
        for (const controller of controllersRef.current.values()) controller.abort();
        store.cancelAll();
    }, [store]);

    /**
     * How far a file is, by the bytes sent. All of them sent is not done: the
     * server still puts the file in place, so the row says it is being saved
     * until the answer comes.
     */
    const reportSent = useCallback((id: string, sent: number, total: number) => {
        const saving = sent >= total;
        const progress = saving ? 99 : Math.min(99, Math.floor((sent * 100) / total));
        const job = store.get(id);
        // Most events move no whole percent: nothing to draw.
        if (!job || job.status !== 'uploading' || (job.progress === progress && Boolean(job.saving) === saving)) return;
        store.update(id, { progress, saving });
    }, [store]);

    const uploadNormal = useCallback(async (file: File, transport: UploadTransport, jobId: string, signal: AbortSignal, overwrite = false, path?: string): Promise<Inode> => {
        const { url, form } = transport.single(file, overwrite, path);
        const response = await apiClient.post<Inode>(url, form, {
            headers: { 'Content-Type': 'multipart/form-data' },
            signal,
            onUploadProgress: (progressEvent) => {
                if (progressEvent.total) reportSent(jobId, progressEvent.loaded, progressEvent.total);
            }
        });

        return response.data;
    }, [reportSent]);

    const uploadChunked = useCallback(async (file: File, transport: UploadTransport, jobId: string, signal: AbortSignal, overwrite = false, path?: string): Promise<Inode> => {
        const totalChunks = Math.ceil(file.size / CHUNK_SIZE);

        const init = transport.init();
        const initRes = await apiClient.post<{ upload_id: string }>(init.url, init.body, { signal });
        const uploadId = initRes.data.upload_id;

        try {
            for (let i = 0; i < totalChunks; i++) {
                const start = i * CHUNK_SIZE;
                const end = Math.min(start + CHUNK_SIZE, file.size);
                const chunk = file.slice(start, end);

                await apiClient.post(transport.chunk(uploadId, i), chunk, {
                    headers: { 'Content-Type': 'application/octet-stream' },
                    signal,
                    onUploadProgress: (progressEvent) => {
                        // The request's own bytes, not the file's: never past the chunk.
                        reportSent(jobId, start + Math.min(progressEvent.loaded, end - start), file.size);
                    }
                });
                reportSent(jobId, end, file.size);
            }
        } catch (err) {
            // Cancelled or failed: the session goes now rather than when it
            // expires, and a share's gives back what it held of the share
            // (shared-upload-chunks-2026-10-18.md). A failed finish has
            // already removed it.
            apiClient.post(transport.abort(uploadId)).catch(() => undefined);
            throw err;
        }

        const finish = transport.finish(uploadId, file, totalChunks, overwrite, path);
        const finishRes = await apiClient.post<Inode>(finish.url, finish.body, { signal });
        return finishRes.data;
    }, [reportSent]);

    const createDirectories = useCallback(async (paths: string[], targetIno: number): Promise<Inode[]> => {
        const cleaned = Array.from(new Set(
            paths.map(path => path.replace(/^\/+|\/+$/g, '')).filter(Boolean)
        ));
        if (cleaned.length === 0) return [];

        // One request for the whole batch, but a job so a failure is visible in
        // the transfer panel like every other upload.
        const jobId = randomUUID();
        const controller = new AbortController();
        register([{
            id: jobId,
            name: cleaned.length === 1 ? cleaned[0] : `${cleaned[0]} (+${cleaned.length - 1})`,
            type: 'upload',
            controller,
        }]);
        const made = new Map<number, Inode>();

        try {
            // The server takes UPLOAD_DIRS_MAX_PATHS paths a request; a larger folder goes in parts.
            // A top folder named by two parts is reported by both: keep it once.
            for (const part of chunked(cleaned, UPLOAD_DIRS_MAX_PATHS)) {
                const response = await apiClient.post<Inode[]>(apiUrl(routes.uploadDirs), {
                    parent_id: targetIno,
                    paths: part,
                }, { signal: controller.signal });
                for (const inode of response.data) made.set(inode.id, inode);
            }
            updateJob(jobId, { status: 'completed', progress: 100 });
            return [...made.values()];
        } catch (err: unknown) {
            if (!isAbortLike(err)) updateJob(jobId, { status: 'error', error: failureReason(err) });
            return [...made.values()];
        } finally {
            release(jobId);
        }
    }, [updateJob, register, release]);

    const handleUpload = useCallback(async (files: FileList | File[] | FileWithOrWithoutPath[], destination: UploadDestination, onComplete?: () => void, onFileComplete?: (jobId: string, uploadedFile?: Inode) => void) => {
        const fileArray: FileWithOrWithoutPath[] = Array.from<File | FileWithOrWithoutPath>(files)
            .map((entry) => ('file' in entry ? entry : { file: entry }));

        if (fileArray.length === 0) return;
        const transport = transportFor(destination);

        const preparedJobs = fileArray.map(f => ({
            id: randomUUID(),
            name: f.path || f.file.name,
            type: 'upload' as const,
            controller: new AbortController(),
            file: f.file,
            path: f.path,
        }));
        register(preparedJobs);

        for (const [index, jobInfo] of preparedJobs.entries()) {
            const { id, file, path, controller } = jobInfo;
            // Cancelled while it waited: no request goes out for it.
            if (controller.signal.aborted) {
                release(id);
                continue;
            }

            const attemptUpload = async (overwriteAttr = false): Promise<Inode> => {
                updateJob(id, { status: 'uploading', progress: 0, saving: false });
                if (file.size > CHUNKED_ABOVE) {
                    return await uploadChunked(file, transport, id, controller.signal, overwriteAttr, path);
                }
                return await uploadNormal(file, transport, id, controller.signal, overwriteAttr, path);
            };

            try {
                let uploadedFile: Inode | null = null;
                try {
                    uploadedFile = await attemptUpload(false);
                } catch (err: unknown) {
                    if (errorStatus(err) === 409) {
                        const later = preparedJobs.slice(index + 1).filter((job) => !job.controller.signal.aborted);
                        const resolution = await askConflict(id, jobInfo.name, later.length, controller.signal);

                        if (resolution !== 'overwrite') {
                            updateJob(id, { status: 'cancelled' });
                            // The rest of this drop; another drop's files go on.
                            if (resolution === 'cancel') for (const job of later) cancelJob(job.id);
                            continue;
                        }
                        uploadedFile = await attemptUpload(true);
                    } else {
                        throw err;
                    }
                }

                updateJob(id, { status: 'completed', progress: 100 });
                if (uploadedFile && onFileComplete) onFileComplete(id, uploadedFile);
            } catch (err: unknown) {
                updateJob(id, isAbortLike(err) ? { status: 'cancelled' } : { status: 'error', error: failureReason(err) });
            } finally {
                release(id);
            }
        }
        if (onComplete) onComplete();
    }, [updateJob, uploadChunked, uploadNormal, register, release, askConflict, cancelJob]);

    const handleDelete = useCallback(async <T extends DeletableItem>(items: T[], requestUrl: (item: T) => string = ownInodeUrl): Promise<T[]> => {
        const preparedJobs = items.map(item => ({
            id: randomUUID(),
            name: item.name,
            type: 'delete' as const,
            controller: new AbortController(),
            item,
        }));
        register(preparedJobs);

        const left: T[] = [];
        for (const { id, controller, item } of preparedJobs) {
            // Cancelled while it waited: no DELETE goes out for it.
            if (controller.signal.aborted) {
                release(id);
                left.push(item);
                continue;
            }
            updateJob(id, { status: 'deleting' });
            try {
                await apiClient.delete(requestUrl(item), { signal: controller.signal });
                updateJob(id, { status: 'completed', progress: 100 });
            } catch (err: unknown) {
                left.push(item);
                updateJob(id, isAbortLike(err) ? { status: 'cancelled' } : { status: 'error', error: failureReason(err) });
            } finally {
                release(id);
            }
        }
        return left;
    }, [updateJob, register, release]);

    const actions = useMemo(
        () => ({ handleUpload, createDirectories, handleDelete, cancelJob, cancelAllJobs, clearCompleted, clearSucceeded }),
        [handleUpload, createDirectories, handleDelete, cancelJob, cancelAllJobs, clearCompleted, clearSucceeded],
    );
    return (
        <FileUploadActionsContext.Provider value={actions}>
            <UploadJobStoreContext.Provider value={store}>
                <UploadConflictContext.Provider value={conflicts[0] ?? null}>
                    {children}
                </UploadConflictContext.Provider>
            </UploadJobStoreContext.Provider>
        </FileUploadActionsContext.Provider>
    );
};
