import { afterEach, describe, expect, it } from 'vitest';
import { ApiError, apiClient } from '../../lib/api';
import { checkSetupStatus, describeSettingErrors, getSetupDefaults, setSetupToken, settingErrorsOf, startGoogleDriveOAuth, submitSetup, uploadFavicon } from '../configService';
import { EXAMPLE_SETTINGS } from '../../types/settings.generated';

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

    it('passes on where the setup token was written (SR-7)', async () => {
        const data = { status: 'setup_required', setup_token_file: '/var/lib/rag-system/setup-token' };
        apiClient.defaults.adapter = (async (config) => ({ status: 200, statusText: 'OK', headers: {}, config, data })) as AxiosAdapter;
        expect(await checkSetupStatus()).toEqual({
            setupRequired: true,
            apiDown: false,
            tokenFile: '/var/lib/rag-system/setup-token',
        });
    });
});

// ai-chat-settings-s1-2026-11-12.md: the setup page is told which secrets the server holds, not the
// secrets; it sends the settings back without that list (the server refuses a key that is not a setting).
describe('the secrets the setup page is not sent', () => {
    afterEach(() => {
        apiClient.defaults.adapter = originalAdapter;
    });

    it('are named on the form, and left out of what it sends back', async () => {
        const answered = {
            ...EXAMPLE_SETTINGS,
            ai_chat_url: 'https://chat.example.com',
            ai_chat_token: '',
            configured_secrets: ['ai_chat_url', 'ai_chat_token', 'oidc_client_secret'],
        };
        const sent: unknown[] = [];
        apiClient.defaults.adapter = (async (config) => {
            if (config.method === 'post') sent.push(typeof config.data === 'string' ? JSON.parse(config.data) : config.data);
            return { status: 200, statusText: 'OK', headers: {}, config, data: config.method === 'get' ? answered : {} };
        }) as AxiosAdapter;
        const form = await getSetupDefaults();
        expect(form.configured_secrets).toEqual(['ai_chat_url', 'ai_chat_token', 'oidc_client_secret']);
        expect(form.ai_chat_url).toBe('https://chat.example.com');
        await submitSetup(form);
        expect(sent).toHaveLength(1);
        const body = sent[0] as Record<string, unknown>;
        expect(body).not.toHaveProperty('configured_secrets');
        expect(body.ai_chat_url).toBe('https://chat.example.com');
        expect(body.ai_chat_token).toBe('');
        expect(Object.keys(body).sort()).toEqual(Object.keys(EXAMPLE_SETTINGS).sort());
    });

    it('are none when the server names none', async () => {
        apiClient.defaults.adapter = (async (config) => ({ status: 200, statusText: 'OK', headers: {}, config, data: { ...EXAMPLE_SETTINGS } })) as AxiosAdapter;
        expect((await getSetupDefaults()).configured_secrets).toEqual([]);
    });
});

describe('the setup token (SR-7)', () => {
    const sent: { url?: string; token?: unknown }[] = [];
    const recordHeaders: AxiosAdapter = async (config) => {
        sent.push({ url: config.url, token: config.headers?.['X-Setup-Token'] });
        return { status: 200, statusText: 'OK', headers: {}, config, data: {} };
    };

    afterEach(() => {
        apiClient.defaults.adapter = originalAdapter;
        sent.length = 0;
        setSetupToken('');
    });

    it('goes with every change the wizard makes', async () => {
        apiClient.defaults.adapter = recordHeaders;
        setSetupToken('  0123abcd \n');
        await submitSetup({ ...EXAMPLE_SETTINGS, configured_secrets: ['oidc_client_secret'] });
        await uploadFavicon(new File(['x'], 'favicon.png'), 'bootstrap');
        await startGoogleDriveOAuth({ client_id: 'id', client_secret: 'secret' });
        expect(sent).toEqual([
            { url: '/api/setup', token: '0123abcd' },
            { url: '/api/setup/favicon', token: '0123abcd' },
            { url: '/api/google-drive/oauth/start', token: '0123abcd' },
        ]);
    });

    it('is not sent outside the wizard', async () => {
        apiClient.defaults.adapter = recordHeaders;
        await uploadFavicon(new File(['x'], 'favicon.png'), 'runtime');
        await startGoogleDriveOAuth({ client_id: 'id', client_secret: 'secret' });
        expect(sent.map((request) => request.token)).toEqual([undefined, undefined]);
    });
});

describe('the settings the server refused (AR-36)', () => {
    const refusal = new ApiError({
        kind: 'client',
        status: 400,
        code: 'invalid_settings',
        message: '',
        body: {
            error: 'invalid_settings',
            message: '',
            fields: [
                { field: 'ai_index_batch_size', code: 'at_least', min: 1 },
                { field: 'backends.0.acl', code: 'not_a_uid' },
            ],
        },
    });

    it('are read from the answer, each with its code', () => {
        expect(settingErrorsOf(refusal).map((error) => error.code)).toEqual(['at_least', 'not_a_uid']);
        expect(settingErrorsOf(new ApiError({ kind: 'client', status: 400, code: 'bad_request', message: '' }))).toEqual([]);
        expect(settingErrorsOf(new Error('no'))).toEqual([]);
    });

    it('are said with the key and the translated reason', () => {
        const t = ((key: string, values?: { min?: number }) => `${key}${values?.min ?? ''}`) as unknown as Parameters<typeof describeSettingErrors>[1];
        expect(describeSettingErrors(settingErrorsOf(refusal), t)).toBe(
            'ai_index_batch_size: settings.invalid.at_least1 / backends.0.acl: settings.invalid.not_a_uid',
        );
    });
});
