import { useEffect, useState } from 'react';
import { apiClient, apiUrl, routes } from '../lib/api';
import { extensionOf } from '../utils/fileExtensions';
import type { AdvancedCapabilities, AdvancedConversion } from '../types/conversionAdvanced.generated';
import type { JobKind, JobOutput, JobState, UserJob } from '@sskrc/ai-router-types/userJobs';

export type { JobKind, JobOutput, JobState, UserJob };

/**
 * The jobs a user waits for (conversions, upscales, background removals): one set of routes,
 * `/jobs`, whatever the kind (architecture-review-user-jobs-2026-10-18.md).
 */

/** A job to start, by its kind. A conversion goes to a preset's format or as the advanced settings say. */
export type StartJobRequest =
    | { kind: 'conversion'; source_uuid: string; target_format: string; save_to_storage: boolean; options?: Record<string, string> }
    | { kind: 'conversion'; source_uuid: string; advanced: AdvancedConversion; save_to_storage: boolean }
    | { kind: 'upscale'; source_uuid: string; model_id?: string; save_to_storage: boolean }
    | { kind: 'separation'; source_uuid: string; model_id?: string; format: StemFormat; save_to_storage: boolean }
    | { kind: 'background-removal'; source_uuid: string; save_to_storage: boolean };

/** What a separation's stems can be written as. */
export type StemFormat = 'flac' | 'wav' | 'mp3';

/** One model of the separation engine that users may pick (`GET jobs/separation/models`). */
export interface SeparationModel {
    id: string;
    label?: string;
    stems: string[];
}

export interface UpscaleModel {
    id: string;
    scale: number;
    label: string;
    description: string;
}

/** What each kind takes; `null` for a kind switched off. */
export interface JobCapabilities {
    conversion: {
        extensions: Record<string, string>;
        formats: Record<string, string[]>;
        /** The advanced mode's choices; `null` until the server has asked its ffmpeg. */
        advanced: AdvancedCapabilities | null;
    } | null;
    upscale: { default_model_id: string; output_format: string; supported_input_extensions: string[]; models: UpscaleModel[] } | null;
    /** `null` while no engine serves the use; the models are asked for on their own. */
    separation: { extensions: string[]; formats: StemFormat[]; max_minutes: number } | null;
    /** The video player's dub: the separation, the speech and the translation all answer. */
    dubbing: boolean;
    /** `null` while AI-Router has no background removal engine; the pictures it reads otherwise. */
    background_removal: { extensions: string[] } | null;
    /** The transcript's translation of the subtitles: a translation row answers. */
    subtitle_translation: boolean;
}

export const startJob = async (request: StartJobRequest): Promise<UserJob> =>
    (await apiClient.post<UserJob>(apiUrl(routes.jobs), request)).data;

/** Every job of the caller's the server has (running, or finished and not yet expired). */
export const listJobs = async (): Promise<UserJob[]> =>
    (await apiClient.get<UserJob[]>(apiUrl(routes.jobs))).data;

export const getJob = async (id: string): Promise<UserJob> =>
    (await apiClient.get<UserJob>(apiUrl(routes.job, { job_id: id }))).data;

export const cancelJob = async (id: string): Promise<void> => {
    await apiClient.delete(apiUrl(routes.job, { job_id: id }));
};

export const getSeparationModels = async (): Promise<SeparationModel[]> =>
    (await apiClient.get<SeparationModel[]>(apiUrl(routes.jobSeparationModels))).data;

const getJobCapabilities = async (): Promise<JobCapabilities> =>
    (await apiClient.get<JobCapabilities>(apiUrl(routes.jobCapabilities))).data;

/** The download of a job's output `output` (its place in the job's `outputs`). */
export const jobDownloadUrl = (id: string, output = 0): string =>
    apiUrl(routes.jobDownload, { job_id: id }, output > 0 ? { query: { output: String(output) } } : undefined);

/** The caller's jobs as they change: a `snapshot` event, then one per change. */
export const jobEventsUrl = (): string => apiUrl(routes.jobEvents);

/**
 * How long an answer is used before it is asked again: the engines it tells
 * of (separation, speech, translation) come and go with the services
 * (ai-feature-availability-2026-10-27.md).
 */
const CAPABILITIES_TTL_MS = 30_000;

let capabilitiesRequest: { at: number; answer: Promise<JobCapabilities> } | null = null;
let loadedCapabilities: JobCapabilities | null = null;

/**
 * What the job kinds take, asked once for every reader of it in
 * `CAPABILITIES_TTL_MS` (architecture-review-file-icons-2026-10-18.md): the
 * details panel's menu, the conversion and upscale dialogs and the player
 * read the same answer, the server's. The menu used to decide by the file
 * kinds (any video, audio or image) while the dialog asked the server, so it
 * offered a conversion the dialog then refused. A failed ask is asked again
 * next time.
 */
const loadJobCapabilities = (): Promise<JobCapabilities> => {
    if (!capabilitiesRequest || Date.now() - capabilitiesRequest.at > CAPABILITIES_TTL_MS) {
        const request = {
            at: Date.now(),
            answer: getJobCapabilities().then(
                (capabilities) => {
                    loadedCapabilities = capabilities;
                    return capabilities;
                },
                (error: unknown) => {
                    if (capabilitiesRequest === request) capabilitiesRequest = null;
                    throw error;
                },
            ),
        };
        capabilitiesRequest = request;
    }
    return capabilitiesRequest.answer;
};

/** What a conversion makes of `name` (`video`, `audio`, `image`), or null when it takes none. */
export const conversionMediaType = (capabilities: JobCapabilities | null, name: string): string | null =>
    capabilities?.conversion?.extensions[extensionOf(name)] ?? null;

/** Whether the upscaler takes `name`. */
export const canUpscale = (capabilities: JobCapabilities | null, name: string): boolean =>
    capabilities?.upscale?.supported_input_extensions.includes(extensionOf(name)) ?? false;

/** Whether the background of the picture `name` can be taken away (`background-removal`). */
export const canRemoveBackground = (capabilities: JobCapabilities | null, name: string): boolean =>
    capabilities?.background_removal?.extensions.includes(extensionOf(name)) ?? false;

/** Whether a separation takes `name` (a sound or a video the server reads). */
export const canSeparate = (capabilities: JobCapabilities | null, name: string): boolean =>
    capabilities?.separation?.extensions.includes(extensionOf(name)) ?? false;

/**
 * `loadJobCapabilities` for a component, asked again every
 * `CAPABILITIES_TTL_MS` while it is shown: null until the answer is in,
 * `failed` when none could be read. A failed ask keeps the last answer.
 */
export const useJobCapabilities = (): { capabilities: JobCapabilities | null; failed: boolean } => {
    const [state, setState] = useState<{ capabilities: JobCapabilities | null; failed: boolean }>(() => ({
        capabilities: loadedCapabilities,
        failed: false,
    }));
    useEffect(() => {
        let live = true;
        const ask = () => loadJobCapabilities().then(
            (capabilities) => {
                if (live) setState((was) => (was.capabilities === capabilities && !was.failed ? was : { capabilities, failed: false }));
            },
            () => {
                if (live) setState((was) => (was.capabilities ? was : { capabilities: null, failed: true }));
            },
        );
        void ask();
        const timer = window.setInterval(() => void ask(), CAPABILITIES_TTL_MS);
        return () => {
            live = false;
            window.clearInterval(timer);
        };
    }, []);
    return state;
};
