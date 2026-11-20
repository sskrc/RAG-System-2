import { apiClient, apiFetch, apiUrl, errorStatus, routes } from '../api';
import type { SpeechEngine } from '../../types/api.generated';
import { SpeechError } from './speechError';

/** What the speech engine says of itself: whether there is one, its voices and its credits. */
export const fetchSpeechEngine = async (signal?: AbortSignal): Promise<SpeechEngine> => {
    const response = await apiClient.get<SpeechEngine>(apiUrl(routes.aiSpeechEngine), { signal, timeout: 15_000 });
    return response.data;
};

const failureOf = (status: number | undefined) => (status === 429 ? 'busy' : status === 503 ? 'unavailable' : status === 422 ? 'voice' : 'failed');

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
        throw new SpeechError(failureOf(errorStatus(error)));
    }
};

/**
 * One piece of text as sound, the body of the answer as it arrives (a WAV whose length fields may say
 * `0xFFFFFFFF`: the length is not known when it begins). Refused, it is a `SpeechError` before any sound,
 * as `synthesizeSpeech` says it.
 */
export const openSpeechStream = async (text: string, voice: string, speed: number, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> => {
    try {
        const response = await apiFetch(apiUrl(routes.aiSpeech), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, voice, speed }),
            signal,
        });
        if (!response.body) throw new SpeechError('failed');
        return response.body;
    } catch (error) {
        if (signal.aborted || error instanceof SpeechError) throw error;
        throw new SpeechError(failureOf(errorStatus(error)));
    }
};
