// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const get = vi.fn();
vi.mock('../../../lib/api', async (original) => ({ ...(await original<object>()), apiClient: { get: (url: string) => get(url) } }));

import FailedTasks from '../FailedTasks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const task = (n: number) => ({ id: `t${n}`, queue: 'tasks:ocr', task_type: 'ocr', payload: { path: `/scan-${n}.pdf` }, attempts: 5, last_error: `why ${n}`, age_seconds: n });
let host: HTMLDivElement;
let root: Root;
const press = () => act(async () => host.querySelector('button')!.click());

beforeEach(() => {
    get.mockReset();
    host = document.createElement('div');
    root = createRoot(host);
    act(() => root.render(<FailedTasks queue="tasks:ocr" newest={[1, 2, 3, 4].map(task)} total={12} />));
});
afterEach(() => act(() => root.unmount()));

describe('the failed tasks of a queue', () => {
    it('opens from the newest three to all of them, and closes again', async () => {
        expect(host.textContent).toContain('/scan-3.pdf');
        expect(host.textContent).not.toContain('/scan-4.pdf');
        get.mockResolvedValue({ data: Array.from({ length: 12 }, (_, i) => task(i + 1)) });
        await press();
        expect(get.mock.calls[0][0]).toContain('queue=tasks%3Aocr');
        expect(host.textContent).toContain('/scan-12.pdf');
        expect(host.textContent).toContain('why 12');
        await press();
        expect(host.textContent).not.toContain('/scan-12.pdf');
    });

    it('says when the list could not be read, and keeps the newest', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        get.mockRejectedValue(new Error('offline'));
        await press();
        expect(host.querySelector('[role=alert]')).not.toBeNull();
        expect(host.textContent).toContain('/scan-1.pdf');
    });
});
