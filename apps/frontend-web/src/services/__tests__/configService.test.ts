import { afterEach, describe, expect, it } from 'vitest';
import { apiClient } from '../../lib/api';
import { checkSetupStatus, setSetupToken, startGoogleDriveOAuth, submitSetup, uploadFavicon, validateBackendAccess, validateUnifiedConfig } from '../configService';
import { defaultUnifiedConfig } from '../../types/config';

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
        await submitSetup(defaultUnifiedConfig('ja'));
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

describe('backend access (SR-17)', () => {
    it('takes uids and * as ACL keys and whole numbers as owner ids', () => {
        const fs = { name: 'docs', backend_type: 'fs' as const, path: '/srv/docs' };
        expect(validateBackendAccess(fs)).toBeNull();
        expect(validateBackendAccess({ ...fs, owner_uid: 20001, owner_gid: null, acl: { '*': ['Read'], '20002': ['Read', 'Write'] } })).toBeNull();
        expect(validateBackendAccess({ ...fs, acl: { alice: ['Read'] } })).toContain('alice');
        expect(validateBackendAccess({ ...fs, owner_uid: -1 })).toContain('owner uid');
        expect(validateBackendAccess({ ...fs, owner_gid: 1.5 })).toContain('owner gid');
    });

    it('refuses to save a backend whose ACL the server would not accept', () => {
        const config = {
            ...defaultUnifiedConfig('ja'),
            backends: [{ name: '', backend_type: 'fs' as const, path: '/srv/docs', acl: { 'user name': ['Read' as const] } }],
        };
        expect(validateUnifiedConfig(config, 'runtime')).toContain('user name');
    });
});
