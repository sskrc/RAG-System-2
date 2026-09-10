import { api, apiClient } from '../lib/api';
export type JobStatus = 'Pending' | 'Running' | 'Completed' | 'Failed' | 'Cancelled';

export interface ConversionJob {
    id: string;
    source: string;
    target: string;
    status: JobStatus | { Failed: string };
    progress: number;
    created_at: number;
    output_uuid: string | null;
    output_filename: string | null;
    parent_ino: number | null;
    save_to_storage: boolean;
    downloaded?: boolean;
}

// Helper to normalize status string/object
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

export interface Capabilities {
    extensions: Record<string, string>;
    formats: Record<string, string[]>;
}

export const startConversion = async (source: string, targetFormat: string, saveToStorage: boolean, options?: Record<string, string>): Promise<string> => {
    const response = await apiClient.post(api.fs('convert'), { source, target_format: targetFormat, save_to_storage: saveToStorage, options });
    return response.data.job_id;
};

export const getJobStatus = async (jobId: string): Promise<ConversionJob> => {
    const response = await apiClient.get(api.fs(`convert/jobs/${jobId}`));
    return response.data;
};

export const cancelJob = async (jobId: string): Promise<void> => {
    await apiClient.delete(api.fs(`convert/jobs/${jobId}`));
};

export const getCapabilities = async (): Promise<Capabilities> => {
    const response = await apiClient.get(api.fs('convert/capabilities'));
    return response.data;
};
