import { afterEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { apiClient, apiFetch, apiPost, onAuthFailure } from '../client';
import { ApiError, errorMessage, errorStatus } from '../errors';

/** An adapter that answers every request with `status` and `data`, the way axios's own do. */
const answer = (status: number, data: unknown) => async (config: InternalAxiosRequestConfig) => {
    throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, null, {
        status,
        statusText: '',
        headers: {},
        config: { ...config, headers: new AxiosHeaders() },
        data,
    });
};

const rejection = async (promise: Promise<unknown>) => {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error('expected a rejection');
};

describe('apiClient failures', () => {
    it('reject with an ApiError that carries the status, the code and the backend text', async () => {
        const error = await rejection(
            apiClient.post('/x', {}, { adapter: answer(409, { error: 'conflict', message: 'name exists' }) }),
        );
        expect(error).toBeInstanceOf(ApiError);
        expect(errorStatus(error)).toBe(409);
        expect((error as ApiError).code).toBe('conflict');
        expect(errorMessage(error, 'fallback')).toBe('name exists');
    });

    it('have no detail when the body had no text, so the caller\'s fallback shows', async () => {
        const error = await rejection(apiClient.post('/x', {}, { adapter: answer(500, '') }));
        expect((error as ApiError).message).toBe('Request failed with status code 500');
        expect(errorMessage(error, 'fallback')).toBe('fallback');
    });

    it('read the error body of a blob request', async () => {
        const body = new Blob(
            [JSON.stringify({ error: 'payload_too_large', message: 'too many files' })],
            { type: 'application/json' },
        );
        const error = await rejection(apiClient.post('/x', {}, { responseType: 'blob', adapter: answer(413, body) }));
        expect(errorMessage(error, 'fallback')).toBe('too many files');
    });
});

describe('the sign-in redirect', () => {
    it('fires on a 401, but not for a call that checks a typed credential (PA-244)', async () => {
        const seen: number[] = [];
        const unregister = onAuthFailure((error) => seen.push(error.status ?? 0));
        try {
            await rejection(apiClient.post('/x', {}, { adapter: answer(401, '') }));
            expect(seen).toEqual([401]);
            await rejection(apiPost('/x', {}, { adapter: answer(401, ''), skipAuthRedirect: true }));
            expect(seen).toEqual([401]);
        } finally {
            unregister();
        }
    });
});

describe('apiFetch failures', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('carry the backend text as detail, and none when the body was empty', async () => {
        vi.stubGlobal('fetch', async () => new Response(
            JSON.stringify({ error: 'conflict', message: 'slug taken' }),
            { status: 409, statusText: 'Conflict' },
        ));
        const withText = await rejection(apiFetch('/x'));
        expect(errorMessage(withText, 'fallback')).toBe('slug taken');
        expect((withText as ApiError).code).toBe('conflict');

        vi.stubGlobal('fetch', async () => new Response('', { status: 502, statusText: 'Bad Gateway' }));
        const empty = await rejection(apiFetch('/x'));
        expect((empty as ApiError).message).toBe('502 Bad Gateway');
        expect(errorMessage(empty, 'fallback')).toBe('fallback');
    });
});
