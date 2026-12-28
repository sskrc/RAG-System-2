// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { EXAMPLE_SETTINGS } from '../../types/settings.generated';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const submitSetup = vi.fn();
vi.mock('../../services/configService', async (original) => ({
    ...(await original<object>()),
    checkSetupStatus: async () => ({ setupRequired: true, apiDown: false }),
    getSetupDefaults: async () => ({ ...EXAMPLE_SETTINGS, auth_enabled: true, oidc_issuer_url: 'https://id.example.com', configured_secrets: [] }),
    submitSetup: (...args: unknown[]) => submitSetup(...args),
}));
// The form's own fields are not what is looked at here.
vi.mock('../Config/UnifiedConfigForm', () => ({
    default: ({ config, setConfig, error, errorAction, onSubmit }: {
        config: object; setConfig: (next: object) => void; error: string | null; errorAction: React.ReactNode; onSubmit: (e: React.FormEvent) => void;
    }) => (
        <form onSubmit={onSubmit}>
            <p role="alert">{error}</p>
            {errorAction}
            <button type="button" onClick={() => setConfig({ ...config, oidc_issuer_url: 'https://other.example.com' })}>edit</button>
            <button type="submit">submit</button>
        </form>
    ),
}));

import SetupWizard from '../SetupWizard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const refusal = new ApiError({
    kind: 'client', status: 400, code: 'invalid_settings', message: '',
    body: { fields: [{ field: 'oidc_issuer_url', code: 'issuer_unanswered' }] },
});
let host: HTMLDivElement;
let root: Root;
const button = (name: string) => [...host.querySelectorAll('button')].find((one) => one.textContent === name);
const press = (name: string) => act(async () => button(name)!.click());

beforeEach(async () => {
    submitSetup.mockReset();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<SetupWizard />));
    const token = host.querySelector<HTMLInputElement>('#setup-token')!;
    act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(token, 'token');
        token.dispatchEvent(new Event('input', { bubbles: true }));
    });
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

describe('an identity provider the setup does not find (feature-gaps-2026-12-28.md 59)', () => {
    it('is said by the name of its field, and can be taken as it is', async () => {
        submitSetup.mockRejectedValueOnce(refusal);
        expect(button('setup.confirmIssuerUnchecked')).toBeUndefined();
        await press('submit');
        expect(submitSetup.mock.calls[0][1]).toBe(false);
        expect(host.querySelector('[role="alert"]')!.textContent).toBe('setup.fields.oidcIssuer: settings.invalid.issuer_unanswered');
        submitSetup.mockResolvedValueOnce(undefined);
        await press('setup.confirmIssuerUnchecked');
        expect(submitSetup.mock.calls[1][1]).toBe(true);
        expect(host.textContent).toContain('setup.completeTitle');
    });

    it('offers that for the address that was tried only', async () => {
        submitSetup.mockRejectedValueOnce(refusal);
        await press('submit');
        await press('edit');
        expect(button('setup.confirmIssuerUnchecked')).toBeUndefined();
    });
});
