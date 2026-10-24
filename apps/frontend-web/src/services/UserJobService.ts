import { useEffect, useState } from 'react';
import { apiClient, apiUrl, routes } from '../lib/api';
import { extensionOf } from '../utils/fileExtensions';
import type { AdvancedCapabilities, AdvancedConversion, JobKind, JobOutput, JobState, UserJob } from '../types/userJobs.generated';

export type { JobKind, JobOutput, JobState, UserJob };

/**
 * The jobs a user waits for (conversions, upscales): one set of routes,
 * `/jobs`, whatever the kind (architecture-review-user-jobs-2026-10-18.md).
 */

/** A job to start, by its kind. A conversion goes to a preset's format or as the advanced settings say. */
export type StartJobRequest =
    | { kind: 'conversion'; source_uuid: string; target_format: string; save_to_storage: boolean; options?: Record<string, string> }
    | { kind: 'conversion'; source_uuid: string; advanced: AdvancedConversion; save_to_storage: boolean }
    | { kind: 'upscale'; source_uuid: string; model_id?: string; save_to_storage: boolean }
    | { kind: 'separation'; source_uuid: string; model_id?: string; format: StemFormat; save_to_storage: boolean };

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
}

export const isActiveState = (state: JobState): boolean => state === 'pending' || state === 'running';

export const startJob = async (request: StartJobRequest): Promise<UserJob> =>
    (await apiClient.post<UserJob>(apiUrl(routes.jobs), request)).data;

export const getJob = async (id: string): Promise<UserJob> =>
    (await apiClient.get<UserJob>(apiUrl(routes.job, { job_id: id }))).data;

export const cancelJob = async (id: string): Promise<void> => {
    await apiClient.delete(apiUrl(routes.job, { job_id: id }));
};

export const getSeparationModels = async (): Promise<SeparationModel[]> =>
    (await apiClient.get<SeparationModel[]>(apiUrl(routes.jobSeparationModels))).data;

export const getJobCapabilities = async (): Promise<JobCapabilities> =>
    (await apiClient.get<JobCapabilities>(apiUrl(routes.jobCapabilities))).data;

/** The download of a job's output `output` (its place in the job's `outputs`). */
export const jobDownloadUrl = (id: string, output = 0): string =>
    apiUrl(routes.jobDownload, { job_id: id }, output > 0 ? { query: { output: String(output) } } : undefined);

/** The caller's jobs as they change: a `snapshot` event, then one per change. */
export const jobEventsUrl = (): string => apiUrl(routes.jobEvents);

let capabilitiesRequest: Promise<JobCapabilities> | null = null;
let loadedCapabilities: JobCapabilities | null = null;

/**
 * What the job kinds take, asked once per page
 * (architecture-review-file-icons-2026-10-18.md): the details panel's menu
 * and the conversion and upscale dialogs read the same answer, the server's.
 * The menu used to decide by the file kinds (any video, audio or image) while
 * the dialog asked the server, so it offered a conversion the dialog then
 * refused. A failed ask is asked again next time.
 */
export const loadJobCapabilities = (): Promise<JobCapabilities> => {
    capabilitiesRequest ??= getJobCapabilities().then(
        (capabilities) => {
            loadedCapabilities = capabilities;
            return capabilities;
        },
        (error: unknown) => {
            capabilitiesRequest = null;
            throw error;
        },
    );
    return capabilitiesRequest;
};

/** What a conversion makes of `name` (`video`, `audio`, `image`), or null when it takes none. */
export const conversionMediaType = (capabilities: JobCapabilities | null, name: string): string | null =>
    capabilities?.conversion?.extensions[extensionOf(name)] ?? null;

/** Whether the upscaler takes `name`. */
export const canUpscale = (capabilities: JobCapabilities | null, name: string): boolean =>
    capabilities?.upscale?.supported_input_extensions.includes(extensionOf(name)) ?? false;

/** Whether a separation takes `name` (a sound or a video the server reads). */
export const canSeparate = (capabilities: JobCapabilities | null, name: string): boolean =>
    capabilities?.separation?.extensions.includes(extensionOf(name)) ?? false;

/** `loadJobCapabilities` for a component: null until the answer is in, `failed` when it could not be read. */
export const useJobCapabilities = (): { capabilities: JobCapabilities | null; failed: boolean } => {
    const [state, setState] = useState<{ capabilities: JobCapabilities | null; failed: boolean }>(() => ({
        capabilities: loadedCapabilities,
        failed: false,
    }));
    const known = state.capabilities !== null;
    useEffect(() => {
        if (known) return undefined;
        let live = true;
        loadJobCapabilities().then(
            (capabilities) => { if (live) setState({ capabilities, failed: false }); },
            () => { if (live) setState({ capabilities: null, failed: true }); },
        );
        return () => { live = false; };
    }, [known]);
    return state;
};
