import { afterEach, describe, expect, it } from 'vitest';
import { ApiError, apiClient } from '../../lib/api';
import { changedSettings, checkSetupStatus, describeSettingErrors, getSetupDefaults, setSetupToken, settingErrorsOf, startGoogleDriveOAuth, submitSetup, takeServerSettings, uploadFavicon } from '../configService';
import type { UnifiedConfig } from '../../types/config';
import { EXAMPLE_SETTINGS } from '../../types/settings.generated';
import ja from '../../locales/ja/translation.json';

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
            ai_router_url: 'https://router.example.com',
            ai_router_token: '',
            configured_secrets: ['ai_router_token', 'oidc_client_secret'],
        };
        const sent: unknown[] = [];
        apiClient.defaults.adapter = (async (config) => {
            if (config.method === 'post') sent.push(typeof config.data === 'string' ? JSON.parse(config.data) : config.data);
            return { status: 200, statusText: 'OK', headers: {}, config, data: config.method === 'get' ? answered : {} };
        }) as AxiosAdapter;
        const form = await getSetupDefaults();
        expect(form.configured_secrets).toEqual(['ai_router_token', 'oidc_client_secret']);
        expect(form.ai_router_url).toBe('https://router.example.com');
        await submitSetup(form);
        expect(sent).toHaveLength(1);
        const body = sent[0] as Record<string, unknown>;
        expect(body).not.toHaveProperty('configured_secrets');
        expect(body.ai_router_url).toBe('https://router.example.com');
        expect(body.ai_router_token).toBe('');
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

    it('are said with the label the form gives them and the translated reason', () => {
        const t = ((key: string, values?: { min?: number }) => `${key}${values?.min ?? ''}`) as unknown as Parameters<typeof describeSettingErrors>[1];
        expect(describeSettingErrors(settingErrorsOf(refusal), t)).toBe(
            'settings.ai.indexBatchSize: settings.invalid.at_least1 / setup.backend.numbered setup.backend.acl: settings.invalid.not_a_uid',
        );
    });

    it('have a label there is in the words, wherever they are (feature-gaps-2026-12-28.md 59)', () => {
        const words = (key: string): string => {
            const found = key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], ja);
            return typeof found === 'string' ? found : `missing ${key}`;
        };
        const t = ((key: string, values?: { number?: number }) => words(key).replace('{{number}}', String(values?.number))) as unknown as Parameters<typeof describeSettingErrors>[1];
        const label = (field: string) => describeSettingErrors([{ field, code: 'required' }], t).replace(/: [^:]*$/, '');
        expect(label('oidc_issuer_url')).toBe('OIDC プロバイダー (Issuer) URL');
        expect(label('backends.1.storage_pools.0.path')).toBe(`バックエンド 2 の ${ja.setup.sections.storage} 1`);
        expect(label('external_services.geocodingUrl')).toBe(ja.settings.externalServices.geocodingUrl);
        expect(label('ai_chat_searxng_url')).toBe('SearXNG の URL');
        for (const key of Object.keys(EXAMPLE_SETTINGS)) {
            if (!key.startsWith('ai_chat_')) expect(label(key), key).not.toContain('missing');
        }
        for (const inside of ['path', 'acl', 'storage_pools', 'google_client_id', 'google_client_secret', 'google_refresh_token', 'google_cache_dir', 'google_cache_max_gb']) {
            expect(label(`backends.0.${inside}`), inside).not.toMatch(/missing|backends/);
        }
        // Set in the environment only: the form has no field to name.
        expect(label('api_port')).toBe('api_port');
    });
});

describe('what a save sends (code-leftovers-2026-12-20.md L1・L2)', () => {
    const loaded = { ...EXAMPLE_SETTINGS, configured_secrets: [] } as unknown as UnifiedConfig;

    it('sends only the settings changed since the screen read them', () => {
        expect(changedSettings(loaded, loaded)).toEqual({});
        const key = Object.keys(EXAMPLE_SETTINGS).find((name) => typeof (EXAMPLE_SETTINGS as Record<string, unknown>)[name] === 'boolean')!;
        const edited = { ...loaded, [key]: !(loaded as unknown as Record<string, unknown>)[key] } as UnifiedConfig;
        expect(changedSettings(edited, loaded)).toEqual({ [key]: !(loaded as unknown as Record<string, unknown>)[key] });
    });

    it('takes another admin’s values where this screen changed nothing, and names the settings both changed', () => {
        const flags = Object.keys(EXAMPLE_SETTINGS).filter((name) => typeof (EXAMPLE_SETTINGS as Record<string, unknown>)[name] === 'boolean');
        const [mine, theirs, both] = flags;
        const flip = (config: UnifiedConfig, ...keys: string[]) =>
            ({ ...config, ...Object.fromEntries(keys.map((key) => [key, !(loaded as unknown as Record<string, unknown>)[key]])) }) as UnifiedConfig;
        const here = flip(loaded, mine, both);
        const server = { ...flip(loaded, theirs), [both]: 'other' } as unknown as UnifiedConfig;
        const { config, clashes } = takeServerSettings(here, loaded, server);
        const read = config as unknown as Record<string, unknown>;
        expect(read[theirs]).toBe(!(loaded as unknown as Record<string, unknown>)[theirs]);
        expect(read[mine]).toBe(!(loaded as unknown as Record<string, unknown>)[mine]);
        expect(read[both]).toBe(!(loaded as unknown as Record<string, unknown>)[both]);
        expect(clashes).toEqual([both]);
        // Read again, a save sends this screen's edits and nothing of the other admin's.
        expect(Object.keys(changedSettings(config, server)).sort()).toEqual([both, mine].sort());
    });
});
