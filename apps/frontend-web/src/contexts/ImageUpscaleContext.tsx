import React, { createContext, useContext, useEffect, useEffectEvent, useCallback, useRef, useState, type ReactNode } from 'react';
import { api, isApiError } from '../lib/api';
import {
    startImageUpscale,
    getJobStatus,
    getStatusString,
    cancelJob as serviceCancelJob,
    getDownloadUrl,
    getEventsUrl,
} from '../services/ImageUpscaleService';
import type { ImageUpscaleJob, ImageUpscaleStartResponse } from '../services/ImageUpscaleService';

interface ImageUpscaleContextType {
    jobs: ImageUpscaleJob[];
    addJob: (source: string, modelId: string, saveToStorage?: boolean) => Promise<ImageUpscaleStartResponse>;
    registerJob: (job: Partial<ImageUpscaleJob> & { id: string }) => void;
    removeJob: (jobId: string) => void;
    cancelJob: (jobId: string) => Promise<void>;
    cancelAllJobs: () => Promise<void>;
    clearCompleted: () => void;
    onJobSaved: (callback: () => void) => () => void;
}

const ImageUpscaleContext = createContext<ImageUpscaleContextType | undefined>(undefined);

export const useImageUpscale = () => {
    const context = useContext(ImageUpscaleContext);
    if (!context) {
        throw new Error('useImageUpscale must be used within an ImageUpscaleProvider');
    }
    return context;
};

interface ImageUpscaleProviderProps {
    children: ReactNode;
}

const isCompletedStatus = (status: any) => getStatusString(status) === 'Completed';
const isActiveStatus = (status: any) => {
    const normalized = getStatusString(status);
    return normalized === 'Pending' || normalized === 'Running';
};
const isTerminalStatus = (status: any) => {
    const normalized = getStatusString(status);
    return normalized === 'Completed' || normalized === 'Failed' || normalized === 'Cancelled';
};

const mergeImageUpscaleJob = (
    existing: ImageUpscaleJob | undefined,
    incoming: Partial<ImageUpscaleJob> & { id: string },
): ImageUpscaleJob => {
    const id = incoming.id;
    return {
        id,
        source: incoming.source ?? existing?.source ?? '',
        source_uuid: incoming.source_uuid ?? existing?.source_uuid,
        source_label: incoming.source_label ?? existing?.source_label,
        target: incoming.target ?? existing?.target ?? incoming.output_filename ?? existing?.output_filename ?? '',
        status: incoming.status ?? existing?.status ?? 'Pending',
        progress: typeof incoming.progress === 'number'
            ? incoming.progress
            : (typeof existing?.progress === 'number' ? existing.progress : 0),
        created_at: incoming.created_at ?? existing?.created_at ?? Date.now() / 1000,
        model_id: incoming.model_id ?? existing?.model_id ?? '',
        scale: incoming.scale ?? existing?.scale ?? 0,
        user_id: incoming.user_id ?? existing?.user_id,
        output_uuid: incoming.output_uuid ?? existing?.output_uuid ?? null,
        output_filename: incoming.output_filename ?? existing?.output_filename ?? null,
        parent_ino: incoming.parent_ino ?? existing?.parent_ino ?? null,
        save_to_storage: incoming.save_to_storage ?? existing?.save_to_storage ?? true,
        downloaded: incoming.downloaded ?? existing?.downloaded,
        download_url: incoming.download_url ?? existing?.download_url ?? getDownloadUrl(id),
        status_url: incoming.status_url ?? existing?.status_url ?? api.fs(`ai/image-upscale/jobs/${id}`),
        events_url: incoming.events_url ?? existing?.events_url ?? getEventsUrl(id),
        stage: incoming.stage ?? existing?.stage,
        stage_detail: incoming.stage_detail ?? existing?.stage_detail,
        tile_index: incoming.tile_index ?? existing?.tile_index,
        tile_total: incoming.tile_total ?? existing?.tile_total,
        tile_size: incoming.tile_size ?? existing?.tile_size,
        tile_row: incoming.tile_row ?? existing?.tile_row,
        tile_col: incoming.tile_col ?? existing?.tile_col,
        tile_rows: incoming.tile_rows ?? existing?.tile_rows,
        tile_cols: incoming.tile_cols ?? existing?.tile_cols,
    };
};

export const ImageUpscaleProvider: React.FC<ImageUpscaleProviderProps> = ({ children }) => {
    const [jobs, setJobs] = useState<ImageUpscaleJob[]>([]);
    const savedCallbacksRef = useRef<Set<() => void>>(new Set());
    const notifiedJobsRef = useRef<Set<string>>(new Set());
    const eventSourcesRef = useRef<Map<string, EventSource>>(new Map());

    const activeJobs = jobs.filter(job => isActiveStatus(job.status));
    const activeJobIdsKey = activeJobs.map(job => job.id).sort().join(',');
    const hasActiveJobs = activeJobs.length > 0;

    const closeEventSource = useCallback((jobId: string) => {
        const eventSource = eventSourcesRef.current.get(jobId);
        if (!eventSource) return;
        eventSource.close();
        eventSourcesRef.current.delete(jobId);
    }, []);

    useEffect(() => {
        // The Map is created once and never reassigned, so this local is the
        // same object the cleanup would otherwise read back from the ref.
        const eventSources = eventSourcesRef.current;
        return () => {
            eventSources.forEach((eventSource) => eventSource.close());
            eventSources.clear();
        };
    }, []);

    const pollJob = useCallback(async (jobId: string) => {
        try {
            const updatedJob = await getJobStatus(jobId);
            setJobs(prev => prev.map(job => job.id === jobId ? mergeImageUpscaleJob(job, updatedJob) : job));
        } catch (err) {
            if (isApiError(err) && err.status === 404) {
                // ジョブがサーバーから消えている (保持期限切れ・再起動)。
                // 終端状態に落とさないと 1 秒ごとのポーリングが永久に続く。
                setJobs(prev => prev.map(job => job.id === jobId
                    ? { ...job, status: { Failed: 'job no longer exists' }, downloaded: true }
                    : job));
                return;
            }
            console.error(`Failed to poll image upscale job ${jobId}`, err);
        }
    }, []);

    // Reads the current active set on every tick. The interval itself is only
    // re-created when the set of active job ids changes, so the progress
    // updates arriving every second do not keep resetting the 1s timer.
    const pollActiveJobs = useEffectEvent(() => {
        activeJobs.forEach(job => {
            void pollJob(job.id);
        });
    });

    useEffect(() => {
        if (!hasActiveJobs) return;

        const intervalId = window.setInterval(() => {
            pollActiveJobs();
        }, 1000);

        return () => window.clearInterval(intervalId);
    }, [hasActiveJobs, activeJobIdsKey]);

    // Opening an EventSource is a one-shot setup per job, so this must run only
    // when the set of active job ids changes, while still seeing the job
    // objects (events_url) of the render that changed it.
    const syncEventSources = useEffectEvent(() => {
        const activeIds = new Set(activeJobs.map(job => job.id));

        eventSourcesRef.current.forEach((eventSource, jobId) => {
            if (activeIds.has(jobId)) return;
            eventSource.close();
            eventSourcesRef.current.delete(jobId);
        });

        activeJobs.forEach(job => {
            if (eventSourcesRef.current.has(job.id)) return;

            const eventUrl = job.events_url || getEventsUrl(job.id);
            const eventSource = new EventSource(eventUrl, { withCredentials: true });
            eventSourcesRef.current.set(job.id, eventSource);

            const applySnapshot = (snapshot: Partial<ImageUpscaleJob> & { id?: string }) => {
                if (!snapshot || typeof snapshot !== 'object') return;
                const snapshotId = String(snapshot.id || job.id || '').trim();
                if (!snapshotId) return;
                setJobs(prev => {
                    let found = false;
                    const next = prev.map(existing => {
                        if (existing.id !== snapshotId) return existing;
                        found = true;
                        return mergeImageUpscaleJob(existing, { ...snapshot, id: snapshotId });
                    });
                    if (!found) {
                        next.push(mergeImageUpscaleJob(undefined, { ...snapshot, id: snapshotId }));
                    }
                    return next;
                });
                if (isTerminalStatus(snapshot.status)) {
                    closeEventSource(snapshotId);
                }
            };

            eventSource.onmessage = (event) => {
                try {
                    applySnapshot(JSON.parse(event.data));
                } catch (err) {
                    console.error('Failed to parse image upscale SSE payload:', err);
                }
            };

            eventSource.addEventListener('end', () => {
                closeEventSource(job.id);
            });

            eventSource.onerror = () => {
                if (eventSource.readyState === EventSource.CLOSED) {
                    closeEventSource(job.id);
                }
            };
        });
    });

    useEffect(() => {
        syncEventSources();
    }, [activeJobIdsKey]);

    const addJob = useCallback(async (source: string, modelId: string, saveToStorage: boolean = true) => {
        const response = await startImageUpscale(source, modelId, saveToStorage);
        const newJob = mergeImageUpscaleJob(undefined, {
            id: response.job_id,
            source,
            source_uuid: response.source_uuid,
            source_label: response.source_label,
            target: response.output_filename || '',
            status: 'Pending',
            progress: 0,
            created_at: Date.now() / 1000,
            model_id: response.model_id,
            scale: response.scale,
            output_uuid: null,
            output_filename: response.output_filename || null,
            parent_ino: null,
            save_to_storage: response.save_to_storage,
            downloaded: false,
            download_url: response.download_url,
            status_url: response.status_url,
            events_url: response.events_url,
            stage: 'queued',
            stage_detail: 'waiting for worker',
        });
        setJobs(prev => [...prev, newJob]);
        return response;
    }, []);

    const registerJob = useCallback((job: Partial<ImageUpscaleJob> & { id: string }) => {
        setJobs(prev => {
            if (prev.some(existing => existing.id === job.id)) {
                return prev.map(existing => existing.id === job.id ? mergeImageUpscaleJob(existing, job) : existing);
            }
            return [...prev, mergeImageUpscaleJob(undefined, job)];
        });
    }, []);

    useEffect(() => {
        const completedUnsavedJobs = jobs.filter(job => {
            return isCompletedStatus(job.status) && !job.save_to_storage && !job.output_uuid && !job.downloaded;
        });

        completedUnsavedJobs.forEach(job => {
            const link = document.createElement('a');
            link.href = job.download_url || getDownloadUrl(job.id);
            link.download = job.output_filename || 'upscaled.png';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);

            setJobs(prev => prev.map(existing => existing.id === job.id ? { ...existing, downloaded: true } : existing));
        });

        const completedSavedJobs = jobs.filter(job => {
            return isCompletedStatus(job.status) && job.save_to_storage && job.output_uuid && !notifiedJobsRef.current.has(job.id);
        });
        if (completedSavedJobs.length > 0) {
            completedSavedJobs.forEach(job => notifiedJobsRef.current.add(job.id));
            savedCallbacksRef.current.forEach(cb => cb());
        }
    }, [jobs]);

    const removeJob = useCallback((jobId: string) => {
        setJobs(prev => prev.filter(job => job.id !== jobId));
    }, []);

    const clearCompleted = useCallback(() => {
        setJobs(prev => prev.filter(job => isActiveStatus(job.status)));
    }, []);

    const onJobSaved = useCallback((callback: () => void) => {
        savedCallbacksRef.current.add(callback);
        return () => {
            savedCallbacksRef.current.delete(callback);
        };
    }, []);

    const cancelJob = useCallback(async (jobId: string) => {
        try {
            await serviceCancelJob(jobId);
            setJobs(prev => prev.map(job => job.id === jobId ? { ...job, status: 'Cancelled' } : job));
        } catch (err) {
            console.error(`Failed to cancel image upscale job ${jobId}`, err);
        }
    }, []);

    const cancelAllJobs = useCallback(async () => {
        await Promise.all(activeJobs.map(job => cancelJob(job.id)));
    }, [activeJobs, cancelJob]);

    return (
        <ImageUpscaleContext.Provider value={{ jobs, addJob, registerJob, removeJob, cancelJob, cancelAllJobs, clearCompleted, onJobSaved }}>
            {children}
        </ImageUpscaleContext.Provider>
    );
};
