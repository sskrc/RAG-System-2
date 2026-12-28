// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api/errors';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const get = vi.fn();
vi.mock('react-i18next', async (importOriginal) => {
    const t = (key: string) => key;
    return { ...(await importOriginal<typeof import('react-i18next')>()), useTranslation: () => ({ t, i18n: { language: 'ja' } }) };
});
vi.mock('../../lib/api', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../lib/api')>()),
    apiClient: { get: (...args: unknown[]) => get(...args) },
}));

const { default: SharedPage } = await import('../SharedView');

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
    window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    window.history.replaceState(null, '', '/share/token');
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

// feature-gaps-2026-12-28.md 21
describe('a share that cannot be read', () => {
    it.each([
        [410, 'shared.error.expiredTitle', 'shared.error.title'],
        [404, 'shared.error.title', 'shared.error.expiredTitle'],
    ])('with %i says %s', async (status, shown, hidden) => {
        get.mockRejectedValue(new ApiError({ kind: 'client', message: 'failed', status }));
        await act(async () => root.render(<SharedPage />));
        expect(host.textContent).toContain(shown);
        expect(host.textContent).not.toContain(hidden);
    });
});
