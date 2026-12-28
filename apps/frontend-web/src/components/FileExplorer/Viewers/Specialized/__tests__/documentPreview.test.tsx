// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fetched = vi.fn<(url: string) => Promise<unknown>>();
vi.mock('react-i18next', () => {
    const t = (key: string) => key;
    const i18n = { language: 'ja' };
    return { useTranslation: () => ({ t, i18n }) };
});
vi.mock('../../../../../lib/api', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../../../lib/api')>()),
    apiFetch: (url: string) => fetched(url),
}));

const { default: DocumentPreview } = await import('../DocumentPreview');

let host: HTMLDivElement;
let root: Root;
let office: () => Promise<unknown>;
const isOffice = (url: string) => url.includes('/browser/dist/cool.html');

beforeEach(() => {
    fetched.mockReset().mockImplementation((url) => (isOffice(url)
        ? office()
        : Promise.resolve({ ok: true, json: async () => ({ access_token: 'token' }) })));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
});
const open = () => act(async () => root.render(<DocumentPreview fileUuid="u-1" filename="a.docx" />));
const frame = () => host.querySelector('iframe');

// feature-gaps-2026-12-28.md 23
describe('an Office file', () => {
    it('is framed without waiting for whether the office server answers', async () => {
        office = () => new Promise(() => {});
        await open();
        expect(frame()?.getAttribute('src')).toContain('access_token=token');
    });

    it('says it could not be opened while the office server is down, and opens when tried again', async () => {
        office = () => Promise.reject(new Error('502'));
        await open();
        expect(frame()).toBeNull();
        expect(host.textContent).toContain('preview.specialized.officeFailed');

        office = () => Promise.resolve({ ok: true });
        await act(async () => host.querySelector('button')!.click());
        expect(frame()).not.toBeNull();
        expect(host.textContent).not.toContain('preview.specialized.officeFailed');
    });
});
