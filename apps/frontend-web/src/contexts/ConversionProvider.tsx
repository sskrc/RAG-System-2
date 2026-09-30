import React, { useState, useEffect, useEffectEvent, useCallback, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { startConversion, getJobStatus, getStatusString, cancelJob as serviceCancelJob } from '../services/ConversionService';
import type { ConversionJob } from '../services/ConversionService';
import { api, errorMessage } from '../lib/api';
import { ConversionContext } from './ConversionContext';
import { pollFailureIsFinal, pollRetryDelayMs, serverJobOutcome, withoutSucceeded } from './jobOutcome';

interface ConversionProviderProps {
    children: ReactNode;
}

export const ConversionProvider: React.FC<ConversionProviderProps> = ({ children }) => {
    const { t } = useTranslation();
    const [jobs, setJobs] = useState<ConversionJob[]>([]);
    const savedCallbacksRef = useRef<Set<() => void>>(new Set());
    const notifiedJobsRef = useRef<Set<string>>(new Set());

    // Determine which jobs need polling
    const activeJobs = jobs.filter(j => {
        const s = typeof j.status === 'string' ? j.status : Object.keys(j.status)[0];
        return s === 'Pending' || s === 'Running';
    });
    // Every poll result replaces a job object, so `activeJobs` gets a new identity each
    // second; key the polling interval on the set of active ids instead so it is only
    // re-created when a job starts or finishes.
    const activeJobIdsKey = activeJobs.map(j => j.id).join(',');

    // Per job: polls that failed in a row, and when to ask next. A poll still
    // in flight is skipped too, so a slow answer does not stack a request per
    // second behind it.
    const pollBackoffRef = useRef<Map<string, { failures: number; nextAt: number }>>(new Map());
    const pollsInFlightRef = useRef<Set<string>>(new Set());

    const pollJob = useCallback(async (jobId: string) => {
        const backoff = pollBackoffRef.current.get(jobId);
        if (pollsInFlightRef.current.has(jobId) || (backoff && Date.now() < backoff.nextAt)) return;
        pollsInFlightRef.current.add(jobId);
        try {
            const updatedJob = await getJobStatus(jobId);
            pollBackoffRef.current.delete(jobId);
            setJobs(prev => prev.map(j => j.id === jobId ? updatedJob : j));
        } catch (err) {
            if (pollFailureIsFinal(err)) {
                // The server will never report this job again (PA-245).
                pollBackoffRef.current.delete(jobId);
                const reason = errorMessage(err, t('jobs.conversionGone'));
                setJobs(prev => prev.map(j => j.id === jobId ? { ...j, status: { Failed: reason } } : j));
                return;
            }
            const failures = (backoff?.failures ?? 0) + 1;
            pollBackoffRef.current.set(jobId, { failures, nextAt: Date.now() + pollRetryDelayMs(failures) });
            console.error(`Failed to poll job ${jobId}`, err);
        } finally {
            pollsInFlightRef.current.delete(jobId);
        }
    }, [t]);

    const pollActiveJobs = useEffectEvent(() => {
        activeJobs.forEach(job => pollJob(job.id));
    });

    useEffect(() => {
        if (activeJobIdsKey === '') return;

        const intervalId = setInterval(() => {
            pollActiveJobs();
        }, 1000); // Poll every second

        return () => clearInterval(intervalId);
    }, [activeJobIdsKey]);

    const addJob = async (source: string, targetFormat: string, saveToStorage: boolean = true, options?: Record<string, string>) => {
        try {
            const jobId = await startConversion(source, targetFormat, saveToStorage, options);
            const newJob: ConversionJob = {
                id: jobId,
                source,
                target: '',
                status: 'Pending',
                progress: 0,
                created_at: Date.now() / 1000,
                output_uuid: null,
                output_filename: null,
                parent_ino: null,
                save_to_storage: saveToStorage,
            };
            setJobs(prev => [...prev, newJob]);
        } catch (err) {
            console.error("Failed to start conversion job", err);
            alert(t('jobs.conversionStartFailed'));
        }
    };

    const registerJob = useCallback((job: Partial<ConversionJob> & { id: string }) => {
        setJobs(prev => {
            if (prev.some(existing => existing.id === job.id)) return prev;
            const normalizedJob: ConversionJob = {
                id: job.id,
                source: job.source || '',
                target: job.target || '',
                status: job.status || 'Pending',
                progress: typeof job.progress === 'number' ? job.progress : 0,
                created_at: job.created_at || Date.now() / 1000,
                output_uuid: job.output_uuid ?? null,
                output_filename: job.output_filename ?? null,
                parent_ino: job.parent_ino ?? null,
                save_to_storage: job.save_to_storage ?? true,
                downloaded: job.downloaded,
            };
            return [...prev, normalizedJob];
        });
    }, []);

    // Auto-download logic + saved-to-storage notification
    useEffect(() => {
        const completedUnsavedJobs = jobs.filter(j => {
            const s = getStatusString(j.status);
            return s === 'Completed' && !j.save_to_storage && !j.output_uuid && !j.downloaded;
        });

        completedUnsavedJobs.forEach(job => {
            // Trigger download
            const link = document.createElement('a');
            link.href = api.fs(`convert/jobs/${job.id}/download`);
            link.download = job.output_filename || 'download';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);

            // Mark as downloaded locally to avoid multiple triggers
            setJobs(prev => prev.map(j => j.id === job.id ? { ...j, downloaded: true } : j));
        });

        // Notify when save_to_storage jobs complete
        const completedSavedJobs = jobs.filter(j => {
            const s = getStatusString(j.status);
            return s === 'Completed' && j.save_to_storage && j.output_uuid && !notifiedJobsRef.current.has(j.id);
        });
        if (completedSavedJobs.length > 0) {
            completedSavedJobs.forEach(j => notifiedJobsRef.current.add(j.id));
            savedCallbacksRef.current.forEach(cb => cb());
        }
    }, [jobs]);

    const removeJob = (jobId: string) => {
        setJobs(prev => prev.filter(j => j.id !== jobId));
    };

    const clearCompleted = useCallback(() => {
        setJobs(prev => prev.filter(j => serverJobOutcome(j.status) === 'active'));
    }, []);

    const clearSucceeded = useCallback(() => {
        setJobs(prev => withoutSucceeded(prev, j => serverJobOutcome(j.status)));
    }, []);

    const onJobSaved = useCallback((callback: () => void) => {
        savedCallbacksRef.current.add(callback);
        return () => { savedCallbacksRef.current.delete(callback); };
    }, []);

    const cancelJob = useCallback(async (jobId: string) => {
        try {
            await serviceCancelJob(jobId);
            setJobs(prev => prev.map(j => j.id === jobId ? { ...j, status: 'Cancelled' } : j));
        } catch (err) {
            console.error(`Failed to cancel job ${jobId}`, err);
        }
    }, []);

    // The transfer widget's "cancel all" stopped uploads and upscales but not
    // conversions (PA-285).
    const cancelAllJobs = useCallback(async () => {
        await Promise.all(activeJobs.map(job => cancelJob(job.id)));
    }, [activeJobs, cancelJob]);

    return (
        <ConversionContext.Provider value={{ jobs, addJob, registerJob, removeJob, cancelJob, cancelAllJobs, clearCompleted, clearSucceeded, onJobSaved }}>
            {children}
        </ConversionContext.Provider>
    );
};
