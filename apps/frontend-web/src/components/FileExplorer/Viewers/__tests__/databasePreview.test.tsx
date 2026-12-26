// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

interface Request { url: string; signal: AbortSignal; resolve: (body: unknown) => void }
const requests: Request[] = [];

vi.mock('../../../../lib/api', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../../lib/api')>()),
    apiClient: {
        get: (url: string, { signal }: { signal: AbortSignal }) => new Promise((resolve) => {
            requests.push({ url, signal, resolve: (data) => resolve({ data }) });
        }),
    },
}));
vi.mock('react-i18next', () => {
    const t = (key: string) => key;
    return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

import DatabasePreview from '../Code/DatabasePreview';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    requests.length = 0;
    host = document.createElement('div');
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
});

const answer = (request: Request, body: unknown) => act(async () => { request.resolve(body); });
const rows = (value: string) => ({ columns: ['name'], rows: [[value]] });

it('lists the tables, opens the first, and shows only the table picked last', async () => {
    await act(async () => { root.render(<DatabasePreview fileUuid="a" />); });
    await answer(requests[0], { tables: ['books', 'loans'] });
    await answer(requests[1], rows('first book'));
    expect(host.textContent).toContain('loans');
    expect(host.textContent).toContain('first book');

    const pick = (name: string) => act(async () => { [...host.querySelectorAll('button')].find((button) => button.textContent === name)!.click(); });
    await pick('loans');
    await pick('books');
    expect(requests[2].signal.aborted).toBe(true);
    await answer(requests[3], rows('a book again'));
    await answer(requests[2], rows('a late loan'));
    expect(host.textContent).toContain('a book again');
    expect(host.textContent).not.toContain('a late loan');
});
