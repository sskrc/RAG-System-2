import { api, apiClient } from '../lib/api';
import type { JobKind, JobState, UserJob } from '../types/userJobs.generated';

export type { JobKind, JobState, UserJob };

/**
 * The jobs a user waits for (conversions, upscales): one set of routes,
 * `/jobs`, whatever the kind (architecture-review-user-jobs-2026-10-18.md).
 */

/** A job to start, by its kind. */
export type StartJobRequest =
    | { kind: 'conversion'; source_uuid: string; target_format: string; save_to_storage: boolean; options?: Record<string, string> }
    | { kind: 'upscale'; source_uuid: string; model_id?: string; save_to_storage: boolean };

export interface UpscaleModel {
    id: string;
    scale: number;
    label: string;
    description: string;
}

/** What each kind takes; `null` for a kind switched off. */
export interface JobCapabilities {
    conversion: { extensions: Record<string, string>; formats: Record<string, string[]> } | null;
    upscale: { default_model_id: string; output_format: string; supported_input_extensions: string[]; models: UpscaleModel[] } | null;
}

export const isActiveState = (state: JobState): boolean => state === 'pending' || state === 'running';

export const startJob = async (request: StartJobRequest): Promise<UserJob> =>
    (await apiClient.post<UserJob>(api.fs('jobs'), request)).data;

export const getJob = async (id: string): Promise<UserJob> =>
    (await apiClient.get<UserJob>(api.fs(`jobs/${id}`))).data;

export const cancelJob = async (id: string): Promise<void> => {
    await apiClient.delete(api.fs(`jobs/${id}`));
};

export const getJobCapabilities = async (): Promise<JobCapabilities> =>
    (await apiClient.get<JobCapabilities>(api.fs('jobs/capabilities'))).data;

export const jobDownloadUrl = (id: string): string => api.fs(`jobs/${id}/download`);

/** The caller's jobs as they change: a `snapshot` event, then one per change. */
export const jobEventsUrl = (): string => api.fs('jobs/events');
