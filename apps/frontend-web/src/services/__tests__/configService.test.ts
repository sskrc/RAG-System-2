import { afterEach, describe, expect, it } from 'vitest';
import { apiClient } from '../../lib/api';
import { checkSetupStatus } from '../configService';

/** axios's adapter function type, without importing axios outside lib/api. */
type AxiosAdapter = Extract<NonNullable<typeof apiClient.defaults.adapter>, (...args: never[]) => unknown>;

const originalAdapter = apiClient.defaults.adapter;

/** Answer every request with `status` (or with no response at all), the way axios's adapters reject. */
const answerWith = (status: number | null): AxiosAdapter => async (config) => {
    const error = Object.assign(new Error(status ? `Request failed with status code ${status}` : 'Network Error'), {
        isAxiosError: true,
        config,
        code: status ? 'ERR_BAD_REQUEST' : 'ERR_NETWORK',
        response: status ? { status, statusText: '', headers: {}, config, data: '' } : undefined,
    });
    throw error;
};

describe('checkSetupStatus', () => {
    afterEach(() => {
        apiClient.defaults.adapter = originalAdapter;
    });

    it('treats 404 as "already set up" (PA-286)', async () => {
        apiClient.defaults.adapter = answerWith(404);
        expect(await checkSetupStatus()).toEqual({ setupRequired: false, apiDown: false });
    });

    it('treats no answer, or a 5xx from the proxy, as the API being down', async () => {
        apiClient.defaults.adapter = answerWith(null);
        expect(await checkSetupStatus()).toEqual({ setupRequired: true, apiDown: true });
        apiClient.defaults.adapter = answerWith(502);
        expect(await checkSetupStatus()).toEqual({ setupRequired: true, apiDown: true });
    }, 10_000);

    it('shows the wizard for a 200', async () => {
        apiClient.defaults.adapter = (async (config) => ({ status: 200, statusText: 'OK', headers: {}, config, data: {} })) as AxiosAdapter;
        expect(await checkSetupStatus()).toEqual({ setupRequired: true, apiDown: false });
    });
});
