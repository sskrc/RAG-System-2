import { apiClient, apiUrl, errorStatus, routes } from '../../../../../lib/api';
import { jobDownloadUrl, type UserJob } from '../../../../../services/UserJobService';

/** Why a dub did not begin or stopped, in the words the screens translate. */
export type DubFailure = 'unavailable' | 'busy' | 'unsupported' | 'too_long' | 'speech' | 'translation' | 'separation' | 'failed';

export class DubError extends Error {
    constructor(readonly failure: DubFailure) {
        super(failure);
        this.name = 'DubError';
    }
}

/** The film's sound is made into its instrumental, a minute at a time (a job; the answer is its first state). */
export const startDub = async (fileUuid: string, signal?: AbortSignal): Promise<UserJob> => {
    try {
        const response = await apiClient.post<UserJob>(apiUrl(routes.fileDub, { uuid: fileUuid }), undefined, { signal, timeout: 60_000 });
        return response.data;
    } catch (error) {
        if (signal?.aborted) throw error;
        const status = errorStatus(error);
        if (status === 429) throw new DubError('busy');
        if (status === 403 || status === 404) throw new DubError('unavailable');
        if (status === 415) throw new DubError('unsupported');
        if (status === 400) throw new DubError('too_long');
        throw new DubError('failed');
    }
};

/** The minute `index` of the instrumental of the job, once the job says it is whole. */
export const fetchInstrumental = async (jobId: string, index: number, signal?: AbortSignal): Promise<ArrayBuffer> => {
    const response = await apiClient.get<ArrayBuffer>(jobDownloadUrl(jobId, index), { signal, responseType: 'arraybuffer', timeout: 120_000 });
    return response.data;
};
