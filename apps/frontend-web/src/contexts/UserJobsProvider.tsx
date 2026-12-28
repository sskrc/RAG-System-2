import React, { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
    cancelJob as cancelJobRequest,
    jobDownloadUrl,
    jobEventsUrl,
    listJobs,
    startJob,
    type StartJobRequest,
    type UserJob,
} from '../services/UserJobService';
import { isActiveState } from '../chat/jobState';
import { awaitsDownload, UserJobActionsContext, UserJobListContext, type JobSeed, type TrackedJob } from './UserJobsContext';
import { userJobOutcome, withoutSucceeded } from './jobOutcome';
import useEventCallback from '../hooks/useEventCallback';
import { useReconnectingEventSource } from '../hooks/useReconnectingEventSource';
import { watchUserNews } from '../lib/userNews';

/**
 * The jobs this page follows (conversions, upscales), for the transfer widget
 * and the chat's cards: one provider for every kind
 * (architecture-review-user-jobs-2026-10-18.md). The two kinds had a provider
 * each, one polling every second with a back-off and the other polling and
 * holding an event stream per job at once.
 *
 * While a job is active, one event stream (`/jobs/events`, reconnecting
 * after a drop) brings the server's word on all of the user's jobs: a
 * snapshot when it opens (and again after it fell behind), then each change.
 * A job the page follows that a snapshot does not name is one the server no
 * longer has (PA-245).
 *
 * A job the user started on another screen is followed here too, shown but
 * never downloaded by itself (that screen does; the widget offers a link, as
 * that screen may be this one before a reload, feature-gaps-2026-12-28.md): the user's news says when one begins
 * and as it goes (its state, its stage, each tenth of its progress), and the
 * list is read then, when the page opens and when the news came back after a
 * drop (live-sync-tail-2026-12-15.md T3). Such a job opens no stream of its
 * own: a browser holds only a few connections to one server over HTTP/1.1,
 * and every tab would open one whenever any tab ran a job. Only running ones
 * are taken in: a finished one would bring back what was cleared.
 */
export const UserJobsProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const { t } = useTranslation();
    const [jobs, setJobs] = useState<TrackedJob[]>([]);
    // The server's latest word on each of the user's jobs, followed here or
    // not yet: a job started a moment before its answer came back may have
    // changed in between, and that news is not lost.
    const latestRef = useRef(new Map<string, UserJob>());
    const savedCallbacksRef = useRef(new Set<() => void>());
    const notifiedRef = useRef(new Set<string>());
    const downloadedRef = useRef(new Set<string>());

    // This page's own: another screen's are read from the list as the news comes.
    const hasActive = jobs.some((job) => isActiveState(job.state) && !job.adopted);

    const follow = useCallback((job: TrackedJob) => {
        const latest = latestRef.current.get(job.id);
        const next = latest ? { ...job, ...latest } : job;
        setJobs((prev) => {
            const at = prev.findIndex((existing) => existing.id === job.id);
            if (at < 0) return [...prev, next];
            // The news of it came before this page's own word on it: it is this page's after all,
            // and downloads here as this page asked.
            if (!prev[at].adopted) return prev;
            const taken = prev.slice();
            taken[at] = { ...prev[at], ...next, adopted: false, downloaded: job.downloaded };
            return taken;
        });
    }, []);

    /**
     * The server's list of the user's jobs: another screen's jobs this page
     * shows take its word, one the list no longer names is gone, and a
     * running one this page does not follow yet is taken in.
     */
    const takeList = useEffectEvent((found: UserJob[]) => {
        found.forEach((job) => latestRef.current.set(job.id, job));
        const byId = new Map(found.map((job) => [job.id, job]));
        setJobs((prev) => {
            let changed = false;
            const next = prev.map((job): TrackedJob => {
                if (!job.adopted) return job;
                const fresh = byId.get(job.id);
                if (fresh) {
                    changed = true;
                    return { ...job, ...fresh };
                }
                if (isActiveState(job.state)) {
                    changed = true;
                    return { ...job, state: 'failed', error: t('jobs.jobGone'), stage: null };
                }
                return job;
            });
            const known = new Set(prev.map((job) => job.id));
            const taken = found.filter((job) => isActiveState(job.state) && !known.has(job.id));
            if (taken.length > 0) {
                changed = true;
                next.push(...taken.map((job): TrackedJob => ({ ...job, adopted: true, downloaded: true })));
            }
            return changed ? next : prev;
        });
    });

    useEffect(() => {
        let alive = true;
        const read = () => {
            listJobs().then((found) => {
                if (alive) takeList(found);
            }, (err: unknown) => console.warn('Failed to read the jobs', err));
        };
        read();
        const stop = watchUserNews({
            onItem: (item) => {
                if (item.type === 'jobs') read();
            },
            onResync: read,
        });
        return () => {
            alive = false;
            stop();
        };
    }, []);

    useReconnectingEventSource({
        url: jobEventsUrl,
        enabled: hasActive,
        onMessage: (event) => {
            let message: { snapshot?: UserJob[]; job?: UserJob };
            try {
                message = JSON.parse(String(event.data));
            } catch (err) {
                console.error('Failed to read a job event', err);
                return;
            }
            const snapshot = Array.isArray(message.snapshot);
            const incoming = snapshot ? message.snapshot! : message.job ? [message.job] : [];
            incoming.forEach((job) => latestRef.current.set(job.id, job));
            const byId = new Map(incoming.map((job) => [job.id, job]));
            setJobs((prev) => {
                let changed = false;
                const next = prev.map((job): TrackedJob => {
                    const fresh = byId.get(job.id);
                    if (fresh) {
                        changed = true;
                        return { ...job, ...fresh };
                    }
                    if (snapshot && isActiveState(job.state)) {
                        changed = true;
                        return { ...job, state: 'failed', error: t('jobs.jobGone'), stage: null };
                    }
                    return job;
                });
                return changed ? next : prev;
            });
        },
    });

    // A finished download-only job is downloaded once; a saved one tells the
    // folder views to read their listings again.
    useEffect(() => {
        // A dub's instrumentals are played by the player, never saved as downloads.
        const ready = jobs.filter((job) => job.state === 'completed' && job.kind !== 'dubbing' && !job.save_to_storage && !job.downloaded && !downloadedRef.current.has(job.id));
        ready.forEach((job) => {
            downloadedRef.current.add(job.id);
            // A job of several files (a separation's stems) downloads each.
            job.outputs.forEach((output, index) => {
                const link = document.createElement('a');
                link.href = jobDownloadUrl(job.id, index);
                link.download = output.name || 'download';
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);
            });
        });
        const saved = jobs.filter((job) => job.state === 'completed' && job.save_to_storage && job.outputs.some((output) => output.uuid) && !notifiedRef.current.has(job.id));
        if (saved.length > 0) {
            saved.forEach((job) => notifiedRef.current.add(job.id));
            savedCallbacksRef.current.forEach((callback) => callback());
        }
    }, [jobs]);

    const start = useCallback(async (request: StartJobRequest) => {
        const job = await startJob(request);
        follow(job);
        return job;
    }, [follow]);

    const track = useCallback((seed: JobSeed, options?: { downloaded?: boolean }) => {
        follow({
            state: 'pending',
            error: null,
            progress: 0,
            stage: 'queued',
            created_at: Date.now() / 1000,
            source_name: null,
            outputs: [],
            save_to_storage: true,
            warnings: [],
            ...seed,
            downloaded: options?.downloaded,
        });
    }, [follow]);

    const cancel = useCallback(async (id: string) => {
        try {
            await cancelJobRequest(id);
            setJobs((prev) => prev.map((job) => (job.id === id ? { ...job, state: 'cancelled', stage: null } : job)));
        } catch (err) {
            console.error(`Failed to cancel job ${id}`, err);
        }
    }, []);

    const cancelAll = useEventCallback(async () => {
        await Promise.all(jobs.filter((job) => isActiveState(job.state)).map((job) => cancel(job.id)));
    });

    const clearCompleted = useCallback(() => {
        setJobs((prev) => prev.filter((job) => isActiveState(job.state)));
    }, []);

    const clearSucceeded = useCallback(() => {
        // One whose files wait to be downloaded is not done with yet.
        setJobs((prev) => withoutSucceeded(prev, (job) => (awaitsDownload(job) ? 'active' : userJobOutcome(job.state))));
    }, []);

    const onJobSaved = useCallback((callback: () => void) => {
        savedCallbacksRef.current.add(callback);
        return () => {
            savedCallbacksRef.current.delete(callback);
        };
    }, []);

    const actions = useMemo(
        () => ({ start, track, cancel, cancelAll, clearCompleted, clearSucceeded, onJobSaved }),
        [start, track, cancel, cancelAll, clearCompleted, clearSucceeded, onJobSaved],
    );
    return (
        <UserJobActionsContext.Provider value={actions}>
            <UserJobListContext.Provider value={jobs}>{children}</UserJobListContext.Provider>
        </UserJobActionsContext.Provider>
    );
};
