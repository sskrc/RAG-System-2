import { api, apiClient } from '../lib/api';
export type ImageUpscaleJobStatus = 'Pending' | 'Running' | 'Completed' | 'Failed' | 'Cancelled';

export interface ImageUpscaleJob {
    id: string;
    source: string;
    source_uuid?: string;
    source_label?: string;
    target: string;
    status: ImageUpscaleJobStatus | { Failed: string };
    progress: number;
    created_at: number;
    model_id: string;
    scale: number;
    user_id?: number;
    output_uuid: string | null;
    output_filename: string | null;
    parent_ino: number | null;
    save_to_storage: boolean;
    downloaded?: boolean;
    download_url?: string;
    status_url?: string;
    events_url?: string;
    stage?: string | null;
    stage_detail?: string | null;
    tile_index?: number | null;
    tile_total?: number | null;
    tile_size?: number | null;
    tile_row?: number | null;
    tile_col?: number | null;
    tile_rows?: number | null;
    tile_cols?: number | null;
}

export interface ImageUpscaleModelSpec {
    id: string;
    scale: number;
    label: string;
    description: string;
}

export interface ImageUpscaleCapabilities {
    default_model_id: string;
    output_format: string;
    supported_input_extensions: string[];
    models: ImageUpscaleModelSpec[];
}

export interface ImageUpscaleActivity {
    pending: number;
    running: number;
    active: number;
    total: number;
}

export interface ImageUpscaleStartResponse {
    job_id: string;
    source_uuid: string;
    source_label: string;
    model_id: string;
    scale: number;
    save_to_storage: boolean;
    output_filename: string;
    status_url: string;
    download_url: string;
    events_url: string;
}

export const getStatusString = (status: any): string => {
    if (typeof status === 'string') return status;
    if (typeof status === 'object') {
        if (status.Failed) return 'Failed';
        return Object.keys(status)[0] || 'Unknown';
    }
    return 'Unknown';
};

export const getErrorMessage = (status: any): string | undefined => {
    if (typeof status === 'object' && status.Failed) return status.Failed;
    return undefined;
};

export const startImageUpscale = async (
    source: string,
    modelId: string,
    saveToStorage: boolean,
): Promise<ImageUpscaleStartResponse> => {
    const response = await apiClient.post(api.fs('ai/image-upscale'), {
        source,
        model_id: modelId,
        save_to_storage: saveToStorage,
    });
    return response.data;
};

export const getJobStatus = async (jobId: string): Promise<ImageUpscaleJob> => {
    const response = await apiClient.get(api.fs(`ai/image-upscale/jobs/${jobId}`));
    return response.data;
};

export const cancelJob = async (jobId: string): Promise<void> => {
    await apiClient.delete(api.fs(`ai/image-upscale/jobs/${jobId}`));
};

export const getCapabilities = async (): Promise<ImageUpscaleCapabilities> => {
    const response = await apiClient.get(api.fs('ai/image-upscale/capabilities'));
    return response.data;
};

export const getActivity = async (): Promise<ImageUpscaleActivity> => {
    const response = await apiClient.get(api.fs('ai/image-upscale/activity'));
    return response.data;
};

export const getDownloadUrl = (jobId: string): string => api.fs(`ai/image-upscale/jobs/${jobId}/download`);
export const getEventsUrl = (jobId: string): string => api.fs(`ai/image-upscale/jobs/${jobId}/events`);
