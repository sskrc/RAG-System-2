import { apiClient, apiUrl, errorStatus, routes } from '../api';
import type { SpeechEngine } from '../../types/api.generated';

/** Why a text was not read, in the words the screens translate. */
export type SpeechFailure = 'unavailable' | 'busy' | 'voice' | 'failed';

export class SpeechError extends Error {
    constructor(readonly failure: SpeechFailure) {
        super(failure);
        this.name = 'SpeechError';
    }
}

/** What the speech engine says of itself: whether there is one, its voices and its credits. */
export const fetchSpeechEngine = async (signal?: AbortSignal): Promise<SpeechEngine> => {
    const response = await apiClient.get<SpeechEngine>(apiUrl(routes.aiSpeechEngine), { signal, timeout: 15_000 });
    return response.data;
};

/**
 * One piece of text as sound (a WAV), kept nowhere: the server does not keep
 * it and the browser is told not to. The refusals the server gives are
 * `SpeechError`s the player passes on.
 */
export const synthesizeSpeech = async (text: string, voice: string, speed: number, signal?: AbortSignal): Promise<Blob> => {
    try {
        const response = await apiClient.post<Blob>(apiUrl(routes.aiSpeech), { text, voice, speed }, {
            signal,
            responseType: 'blob',
            timeout: 130_000,
        });
        return response.data;
    } catch (error) {
        if (signal?.aborted) throw error;
        const status = errorStatus(error);
        throw new SpeechError(status === 429 ? 'busy' : status === 503 ? 'unavailable' : status === 422 ? 'voice' : 'failed');
    }
};
