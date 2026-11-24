import React, { useState, useCallback, type ReactNode } from 'react';
import { apiClient, buildUploadForm, errorStatus, isAbortLike, apiUrl, routes } from '../lib/api';
import type { Inode } from '../types';
import { randomUUID } from '../utils/randomId';
import { UPLOAD_DIRS_MAX_PATHS, chunked } from '../hooks/batchCopy';
import {
    FileUploadContext,
    type ConflictInfo,
    type FileWithOrWithoutPath,
    type UploadDestination,
    type UploadJob,
} from './FileUploadContext';
import { uploadJobOutcome, withoutSucceeded } from './jobOutcome';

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

export const FileUploadProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [jobs, setJobs] = useState<UploadJob[]>([]);
    const [conflictInfo, setConflictInfo] = useState<ConflictInfo | null>(null);

    const updateJob = useCallback((id: string, updates: Partial<UploadJob>) => {
        setJobs(prev => prev.map(job => job.id === id ? { ...job, ...updates } : job));
    }, []);

    const clearCompleted = useCallback(() => {
        setJobs(prev => prev.filter(j => j.status !== 'completed' && j.status !== 'error' && j.status !== 'cancelled'));
    }, []);

    const clearSucceeded = useCallback(() => {
        setJobs(prev => withoutSucceeded(prev, j => uploadJobOutcome(j.status)));
    }, []);

    const cancelJob = useCallback((id: string) => {
        setJobs(prev => {
            const job = prev.find(j => j.id === id);
            if (job) {
                if (job.abortController) {
                    job.abortController.abort();
                }
                return prev.map(j => j.id === id ? { ...j, status: 'cancelled' as const } : j);
            }
            return prev;
        });
    }, []);

    const cancelAllJobs = useCallback(() => {
        setJobs(prev => {
            prev.forEach(job => {
                if (job.status === 'uploading' || job.status === 'pending' || job.status === 'deleting') {
                    if (job.abortController) {
                        job.abortController.abort();
                    }
                }
            });
            return prev.map(j => (j.status === 'uploading' || j.status === 'pending' || j.status === 'deleting')
                ? { ...j, status: 'cancelled' as const }
                : j);
        });
    }, []);

    const uploadNormal = useCallback(async (file: File, transport: UploadTransport, jobId: string, signal: AbortSignal, overwrite = false, path?: string): Promise<Inode> => {
        const { url, form } = transport.single(file, overwrite, path);
        const response = await apiClient.post<Inode>(url, form, {
            headers: { 'Content-Type': 'multipart/form-data' },
            signal,
            onUploadProgress: (progressEvent) => {
                if (progressEvent.total) {
                    const percent = Math.round((progressEvent.loaded * 100) / progressEvent.total);
                    updateJob(jobId, { progress: percent, status: 'uploading' });
                }
            }
        });

        return response.data;
    }, [updateJob]);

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
                        if (progressEvent.total) {
                            const chunkPercent = (progressEvent.loaded / progressEvent.total);
                            const totalPercent = Math.round(((i + chunkPercent) / totalChunks) * 100);
                            updateJob(jobId, { progress: totalPercent, status: 'uploading' });
                        }
                    }
                });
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
    }, [updateJob]);

    const createDirectories = useCallback(async (paths: string[], targetIno: number): Promise<Inode[]> => {
        const cleaned = Array.from(new Set(
            paths.map(path => path.replace(/^\/+|\/+$/g, '')).filter(Boolean)
        ));
        if (cleaned.length === 0) return [];

        // One request for the whole batch, but a job so a failure is visible in
        // the transfer panel like every other upload.
        const jobId = randomUUID();
        setJobs(prev => [...prev, {
            id: jobId,
            name: cleaned.length === 1 ? cleaned[0] : `${cleaned[0]} (+${cleaned.length - 1})`,
            progress: 0,
            status: 'pending' as const,
            type: 'upload' as const,
        }]);

        try {
            // The server takes UPLOAD_DIRS_MAX_PATHS paths a request; a larger folder goes in parts.
            // A top folder named by two parts is reported by both: keep it once.
            const made = new Map<number, Inode>();
            for (const part of chunked(cleaned, UPLOAD_DIRS_MAX_PATHS)) {
                const response = await apiClient.post<Inode[]>(apiUrl(routes.uploadDirs), {
                    parent_id: targetIno,
                    paths: part,
                });
                for (const inode of response.data) made.set(inode.id, inode);
            }
            updateJob(jobId, { status: 'completed', progress: 100 });
            return [...made.values()];
        } catch (err: any) {
            updateJob(jobId, { status: 'error', error: err.message });
            return [];
        }
    }, [updateJob]);

    const handleUpload = useCallback(async (files: FileList | File[] | FileWithOrWithoutPath[], destination: UploadDestination, onComplete?: () => void, onFileComplete?: (jobId: string, uploadedFile?: Inode) => void) => {
        const fileArray: { file: File, path?: string }[] = Array.from(files as any).map((f: any) => {
            if (f instanceof File) return { file: f };
            if (f.file) return f;
            return { file: f };
        });

        if (fileArray.length === 0) return;
        const transport = transportFor(destination);

        const preparedJobs = fileArray.map(f => {
            const abortController = new AbortController();
            return {
                id: randomUUID(),
                name: f.path || f.file.name,
                progress: 0,
                status: 'pending' as const,
                type: 'upload' as const,
                abortController,
                file: f.file,
                path: f.path
            };
        });

        setJobs(prev => [...prev, ...preparedJobs.map(({ id, name, progress, status, type, abortController }) => ({ id, name, progress, status, type, abortController }))]);

        for (const jobInfo of preparedJobs) {
            const { id, file, path, abortController } = jobInfo;

            const attemptUpload = async (overwriteAttr = false): Promise<Inode> => {
                updateJob(id, { status: 'uploading' });
                if (file.size > CHUNKED_ABOVE) {
                    return await uploadChunked(file, transport, id, abortController.signal, overwriteAttr, path);
                }
                return await uploadNormal(file, transport, id, abortController.signal, overwriteAttr, path);
            };

            try {
                let uploadedFile: Inode | null = null;
                try {
                    uploadedFile = await attemptUpload(false);
                } catch (err: any) {
                    if (errorStatus(err) === 409) {
                        const resolution = await new Promise<'overwrite' | 'skip' | 'cancel'>((resolve) => {
                            setConflictInfo({
                                name: jobInfo.name,
                                onResolve: (action) => {
                                    setConflictInfo(null);
                                    resolve(action);
                                }
                            });
                        });

                        if (resolution === 'overwrite') {
                            uploadedFile = await attemptUpload(true);
                        } else if (resolution === 'cancel' || resolution === 'skip') {
                            updateJob(id, { status: 'cancelled' });
                            continue;
                        }
                    } else {
                        throw err;
                    }
                }

                updateJob(id, { status: 'completed', progress: 100 });
                if (uploadedFile && onFileComplete) onFileComplete(id, uploadedFile);
            } catch (err: any) {
                if (isAbortLike(err)) {
                    // Stay in cancelled state
                } else {
                    updateJob(id, { status: 'error', error: err.message });
                }
            }
        }
        if (onComplete) onComplete();
    }, [updateJob, uploadChunked, uploadNormal]);

    const handleDelete = useCallback(async (items: any[], onComplete?: () => void) => {
        const preparedJobs = items.map(item => {
            const abortController = new AbortController();
            return {
                id: randomUUID(),
                name: item.name,
                progress: 0,
                status: 'pending' as const,
                type: 'delete' as const,
                abortController,
                ino: item.id
            };
        });

        setJobs(prev => [...prev, ...preparedJobs.map(({ id, name, progress, status, type, abortController }) => ({ id, name, progress, status, type, abortController }))]);

        for (const job of preparedJobs) {
            // Check if already cancelled
            let isCancelled = false;
            setJobs(prev => {
                const currentJob = prev.find(j => j.id === job.id);
                if (currentJob?.status === 'cancelled') isCancelled = true;
                return prev;
            });

            if (isCancelled) continue;

            updateJob(job.id, { status: 'deleting' });
            try {
                await apiClient.delete(apiUrl(routes.inode, { ino: job.ino }), {
                    signal: job.abortController.signal
                });
                updateJob(job.id, { status: 'completed', progress: 100 });
            } catch (err: any) {
                if (isAbortLike(err)) {
                    // Stay in cancelled state
                } else {
                    updateJob(job.id, { status: 'error', error: err.message });
                }
            }
        }
        if (onComplete) onComplete();
    }, [updateJob]);

    return (
        <FileUploadContext.Provider value={{ jobs, handleUpload, createDirectories, handleDelete, cancelJob, cancelAllJobs, clearCompleted, clearSucceeded, conflictInfo, setConflictInfo }}>
            {children}
        </FileUploadContext.Provider>
    );
};
