// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JobMonitoringWidget from '../JobMonitoringWidget';
import type { JobRow } from '../jobRows';

// feature-gaps-2026-12-28.md: a job finished after a reload said "all complete"
// and was gone in 3 seconds, with its file nowhere.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, values?: object) => (values ? `${key} ${JSON.stringify(values)}` : key) }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (patch: Partial<JobRow> = {}): JobRow => ({ id: 'j', type: 'conversion', name: 'a.mp4', progress: 100, outcome: 'completed', cancel: () => undefined, ...patch });
const waiting = row({ downloads: [{ name: 'a.mp4', url: '/api/jobs/j/download' }] });

let host: HTMLDivElement;
let root: Root;
const clearFinished = vi.fn<(keepFailures: boolean) => void>();
const draw = (rows: JobRow[]) => act(() => root.render(<JobMonitoringWidget rows={rows} clearFinished={clearFinished} cancelAll={() => undefined} />));

beforeEach(() => {
    vi.useFakeTimers();
    clearFinished.mockReset();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
});

describe('the widget once nothing runs', () => {
    it('tidies everything when all went well', () => {
        draw([row()]);
        expect(host.textContent).toContain('jobs.allComplete');
        act(() => { vi.advanceTimersByTime(3_000); });
        expect(clearFinished.mock.calls).toEqual([[false]]);
    });

    it('says on the closed widget that a file waits, links to it, and keeps its row until the user clears it', () => {
        draw([waiting]);
        expect(host.textContent).toContain('jobs.downloadsReady {"count":1}');
        act(() => { vi.advanceTimersByTime(3_000); });
        expect(clearFinished.mock.calls).toEqual([[true]]);
        act(() => host.querySelector<HTMLButtonElement>('.job-monitor-header')!.click());
        const link = host.querySelector<HTMLAnchorElement>('a[download]')!;
        expect(link.getAttribute('href')).toBe('/api/jobs/j/download');
        expect(link.download).toBe('a.mp4');
        const clearAll = [...host.querySelectorAll('button')].find((button) => button.textContent === 'jobs.clearAll')!;
        act(() => clearAll.click());
        expect(clearFinished).toHaveBeenLastCalledWith(false);
    });
});
