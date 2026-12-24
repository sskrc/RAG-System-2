// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Inode } from '../../../../types';

const get = vi.fn();
vi.mock('react-i18next', () => {
    const t = (key: string) => key;
    return { useTranslation: () => ({ t }) };
});
vi.mock('../../../../lib/api', async () => {
    const actual = await vi.importActual<typeof import('../../../../lib/api')>('../../../../lib/api');
    return { ...actual, apiClient: { get: (...args: unknown[]) => get(...args), post: vi.fn(async () => ({ data: {} })), delete: vi.fn() } };
});

const { default: ShareSection } = await import('../ShareSection');
const { default: PublishSection } = await import('../PublishSection');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const file = { id: 5, name: 'a.html', kind: 'File' } as Inode;
const share = { handle: 'h', token: 'sharetoken', expires_at: null, has_password: false };
const page = { slug: 'made-page', inode_id: 5, is_dir: false, owner_uid: 1, has_password: false, expires_at: null };
let host: HTMLElement;
let root: Root;

beforeEach(() => {
    get.mockReset();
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

const retry = () => [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('sidebar.listingRetry'));

describe.each([
    ['shares', ShareSection, share, 'SHARETOKEN'],
    ['pages', PublishSection, page, 'MADE-PAGE'],
] as const)('a file\'s %s that could not be read (feature-review 09)', (_, Section, row, shown) => {
    it('says so, and shows them once read again', async () => {
        get.mockRejectedValueOnce(new Error('down')).mockResolvedValue({ data: [row] });
        await act(async () => root.render(<Section file={file} />));
        expect(host.textContent).toContain('sidebar.listingFailed');
        await act(async () => retry()?.click());
        expect(host.textContent).not.toContain('sidebar.listingFailed');
        expect(host.textContent).toContain(shown);
    });

    it('shows nothing of the kind when there are none', async () => {
        get.mockResolvedValue({ data: [] });
        await act(async () => root.render(<Section file={file} />));
        expect(host.textContent).not.toContain('sidebar.listingFailed');
    });

    it('drops an answer that comes after the one to a later question', async () => {
        let answerLate: (value: unknown) => void = () => {};
        get.mockReturnValueOnce(new Promise((resolve) => { answerLate = resolve; })).mockResolvedValue({ data: [] });
        await act(async () => root.render(<Section file={file} />));
        await act(async () => root.render(<Section file={{ ...file, id: 6 } as Inode} />));
        await act(async () => answerLate({ data: [row] }));
        expect(get).toHaveBeenCalledTimes(2);
        expect(host.textContent).not.toContain(shown);
    });
});
