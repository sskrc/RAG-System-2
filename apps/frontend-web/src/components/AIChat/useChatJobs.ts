import { useRef } from 'react';
import { useConversion } from '../../contexts/ConversionContext';
import { useImageUpscale } from '../../contexts/ImageUpscaleContext';
import { getStatusString, type ConversionJob } from '../../services/ConversionService';
import { getJobStatus as getImageUpscaleJobStatus, type ImageUpscaleJob } from '../../services/ImageUpscaleService';
import useEventCallback from '../../hooks/useEventCallback';
import type { Message } from './chatTypes';

type JobFields = Record<string, unknown>;
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const textOr = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

/** A job's id, under either name the server uses. */
export const chatJobId = (job: JobFields) => String(job.job_id || job.id || '').trim();

/**
 * An image upscale the chat started, as the transfer widget tracks it from
 * the start. The tool's event, the executed operation and the restored trace
 * name the same job with slightly different fields (`source_path` on the
 * event, `source` on the operation's job); this reads either.
 */
export const pendingImageUpscaleJob = (job: JobFields): Partial<ImageUpscaleJob> & { id: string } => ({
    id: chatJobId(job),
    source: String(job.source || job.source_path || job.source_uuid || job.source_label || ''),
    source_uuid: textOr(job.source_uuid),
    source_label: textOr(job.source_label),
    target: String(job.output_filename || job.source_label || ''),
    status: 'Pending',
    progress: 0,
    created_at: Date.now() / 1000,
    model_id: String(job.model_id || ''),
    scale: typeof job.scale === 'number' ? job.scale : 0,
    output_uuid: null,
    output_filename: textOr(job.output_filename) ?? null,
    parent_ino: null,
    save_to_storage: typeof job.save_to_storage === 'boolean' ? job.save_to_storage : true,
    downloaded: false,
    download_url: textOr(job.download_url),
    status_url: textOr(job.status_url),
    events_url: textOr(job.events_url),
    stage: 'queued',
    stage_detail: 'waiting for worker',
});

/** A media conversion the chat started, as the transfer widget tracks it from the start. */
export const pendingConversionJob = (job: JobFields): Partial<ConversionJob> & { id: string } => {
    const sourceLabel = text(job.source_path || job.source_label).trim();
    const target = text(job.target_format);
    return {
        id: chatJobId(job),
        source: text(job.source_path || job.source).trim(),
        target,
        status: 'Pending',
        progress: 0,
        output_uuid: null,
        output_filename: sourceLabel ? `${sourceLabel} -> ${target.toUpperCase()}` : null,
        parent_ino: null,
        save_to_storage: typeof job.save_to_storage === 'boolean' ? job.save_to_storage : true,
    };
};

/**
 * The jobs a conversation started (conversions, image upscales), handed to
 * the app-wide transfer widget once each. The widget is the whole app's,
 * not the conversation's: a job is tracked whichever thread is on screen.
 */
export const useChatJobs = () => {
    const { registerJob: registerConversionJob } = useConversion();
    const { registerJob: registerImageUpscaleJob } = useImageUpscale();
    const registeredRef = useRef(new Set<string>());

    /** True the first time an id is seen: the widget gets each job once. */
    const claim = (id: string) => {
        if (!id || registeredRef.current.has(id)) return false;
        registeredRef.current.add(id);
        return true;
    };

    const registerConversions = useEventCallback((jobs: JobFields[]) => {
        for (const job of jobs) if (claim(chatJobId(job))) registerConversionJob(pendingConversionJob(job));
    });

    const registerImageUpscales = useEventCallback((jobs: JobFields[]) => {
        for (const job of jobs) if (claim(chatJobId(job))) registerImageUpscaleJob(pendingImageUpscaleJob(job));
    });

    /**
      * The upscales in a conversation opened again. Registering them blindly as
      * pending re-ran the automatic download of finished jobs on every reload,
      * and kept polling jobs the server had forgotten; the server's state is
      * read first, and a job it no longer has (404: expired, restarted) is not
      * tracked.
      */
    const registerRestored = useEventCallback((messages: Message[]) => {
        for (const message of messages) {
            if (message.role !== 'assistant' || !message.toolTrace) continue;
            for (const trace of message.toolTrace) {
                if (trace.type !== 'tool_result' || trace.tool !== 'image_upscale' || !trace.job_id) continue;
                const id = String(trace.job_id).trim();
                if (!claim(id)) continue;
                getImageUpscaleJobStatus(id)
                    .then((current) => {
                        registerImageUpscaleJob({
                            source_uuid: trace.source_uuid,
                            source_label: trace.source_label,
                            download_url: trace.download_url,
                            status_url: trace.status_url,
                            ...current,
                            id,
                            downloaded: getStatusString(current.status) === 'Completed',
                        });
                    })
                    .catch(() => {
                        // The job is gone: the trace falls back to showing it finished.
                    });
            }
        }
    });

    /** Leaving the conversation: its jobs keep running; the next one starts its own list. */
    const reset = useEventCallback(() => registeredRef.current.clear());

    return { registerConversions, registerImageUpscales, registerRestored, reset };
};
