/**
 * What a conversion job row in the chat shows.
 *
 * The row used to look the job up only in the transfer widget's list and
 * draw "Pending · 0%" when it was not there. Since PA-196 the widget drops a
 * job 3 s after it succeeds, and a conversation opened again later has none
 * of its jobs in the list, so a finished conversion went back to looking
 * like one that never started (PA-287). This keeps the last state seen of
 * every finished job, and asks the server once about the jobs of a
 * conversation that is opened: one still running goes back to the widget,
 * which polls it; a finished one is remembered here; one the server no
 * longer has (it restarted, or the job expired) is shown as such.
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import { useConversion } from '../../contexts/ConversionContext';
import { pollFailureIsFinal, serverJobOutcome } from '../../contexts/jobOutcome';
import { getJobStatus, getStatusString } from '../../services/ConversionService';
import type { ConversionJob } from '../../services/ConversionService';
import type { Message } from './chatTypes';

/** A job's row: `gone` when the server has no record of it, `unknown` while it is being asked. */
export type ConversionJobRow =
    | { kind: 'known'; status: string; progress: number }
    | { kind: 'gone' }
    | { kind: 'unknown' };

/** The ids of the conversion jobs a thread's tool cards show. */
export const conversionJobIdsIn = (messages: Message[]): string[] => {
    const ids = new Set<string>();
    messages.forEach((message) => {
        (message.toolTrace || []).forEach((trace) => {
            (trace.jobs || []).forEach((job) => {
                const id = String(job.job_id || job.id || '').trim();
                if (id) ids.add(id);
            });
        });
    });
    return Array.from(ids);
};

/** The row for a job from what is known of it: tracked by the widget, or last seen finished. */
export const conversionJobRow = (job: ConversionJob | 'gone' | undefined): ConversionJobRow => {
    if (job === 'gone') return { kind: 'gone' };
    if (!job) return { kind: 'unknown' };
    const status = getStatusString(job.status);
    const progress = status === 'Completed' ? 100 : Math.max(0, Math.min(100, job.progress ?? 0));
    return { kind: 'known', status, progress };
};

export const useConversionJobRows = () => {
    const { jobs, registerJob } = useConversion();
    const [finished, setFinished] = useState<Record<string, ConversionJob | 'gone'>>({});
    // The widget's list as of the last render: a job that finished in it is
    // remembered before the widget lets it go.
    const [seenJobs, setSeenJobs] = useState(jobs);
    if (seenJobs !== jobs) {
        setSeenJobs(jobs);
        const done = jobs.filter((job) => serverJobOutcome(job.status) !== 'active' && finished[job.id] !== job);
        if (done.length > 0) {
            setFinished((previous) => ({ ...previous, ...Object.fromEntries(done.map((job) => [job.id, job])) }));
        }
    }

    const asked = useRef(new Set<string>());
    /** Ask the server, once per job and mount, about the jobs of a conversation just opened. */
    const lookUp = useCallback((jobIds: string[]) => {
        jobIds.forEach((id) => {
            if (asked.current.has(id)) return;
            asked.current.add(id);
            void getJobStatus(id)
                .then((job) => {
                    if (serverJobOutcome(job.status) === 'active') {
                        registerJob(job);
                    } else {
                        setFinished((previous) => ({ ...previous, [id]: job }));
                    }
                })
                .catch((error: unknown) => {
                    if (pollFailureIsFinal(error)) {
                        setFinished((previous) => ({ ...previous, [id]: 'gone' }));
                    } else {
                        // The network or the server: the next open asks again.
                        asked.current.delete(id);
                    }
                });
        });
    }, [registerJob]);

    const rowFor = useCallback((jobId: string): ConversionJobRow => (
        conversionJobRow(jobs.find((job) => job.id === jobId) ?? finished[jobId])
    ), [finished, jobs]);

    // One object while the jobs stand still: the chat's message rows are
    // memoized and take it as a prop.
    return useMemo(() => ({ rowFor, lookUp }), [lookUp, rowFor]);
};
