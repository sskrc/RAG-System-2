import { useRef } from 'react';
import { useUserJobs, type JobSeed } from '../../contexts/UserJobsContext';
import useEventCallback from '../../hooks/useEventCallback';

type JobFields = Record<string, unknown>;
const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** A job's id, under either name the server uses. */
export const chatJobId = (job: JobFields) => String(job.job_id || job.id || '').trim();

/**
 * A job the chat started (a conversion, an upscale), as the transfer widget
 * follows it from the start. The tool's event and the executed operation
 * name it the same way (`job_id`, `kind`, `output_name`, `source`).
 */
export const chatJobSeed = (job: JobFields): JobSeed => ({
    id: chatJobId(job),
    kind: job.kind === 'upscale' ? 'upscale' : 'conversion',
    source_name: text(job.source).split('/').pop() || '',
    output_name: text(job.output_name),
    save_to_storage: typeof job.save_to_storage === 'boolean' ? job.save_to_storage : true,
});

/**
 * The jobs a conversation started, handed to the app-wide transfer widget
 * once each. The widget is the whole app's, not the conversation's: a job is
 * followed whichever thread is on screen. The jobs of a conversation opened
 * again are asked about by `useJobRows`.
 */
export const useChatJobs = () => {
    const { track } = useUserJobs();
    const registeredRef = useRef(new Set<string>());

    const registerJobs = useEventCallback((jobs: JobFields[]) => {
        for (const job of jobs) {
            const id = chatJobId(job);
            // The widget gets each job once.
            if (!id || registeredRef.current.has(id)) continue;
            registeredRef.current.add(id);
            track(chatJobSeed(job));
        }
    });

    /** Leaving the conversation: its jobs keep running; the next one starts its own list. */
    const reset = useEventCallback(() => registeredRef.current.clear());

    return { registerJobs, reset };
};
