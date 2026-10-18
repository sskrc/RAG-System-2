// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.fn();
vi.mock('../../../lib/api', async () => {
    const { apiUrl, routes } = await vi.importActual<typeof import('../../../lib/api/routes')>('../../../lib/api/routes');
    return { apiClient: { post: (...args: unknown[]) => post(...args) }, apiUrl, routes };
});
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));

const { default: FusePerformancePanel } = await import('../FusePerformancePanel');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const measured = { seq_read_mbps: 900, seq_write_mbps: 300, rand_read_iops: 1000, latency_us: 5, measured_at: 1_792_206_986 };
const pools = [{ performance: { seq_read_mbps: 1000, seq_write_mbps: 600 } }];

let host: HTMLElement;
let root: Root;

const button = () => host.querySelector('button') as HTMLButtonElement;

beforeEach(() => {
    post.mockReset();
    host = document.createElement('div');
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
});

describe('FusePerformancePanel', () => {
    // AR-23: the server no longer measures the mount at start, so the panel
    // offers to.
    it('offers to measure a mount that was never measured', async () => {
        const onMeasured = vi.fn();
        post.mockResolvedValue({ data: measured });
        await act(async () => root.render(<FusePerformancePanel pools={pools} measure={null} onMeasured={onMeasured} />));
        expect(host.textContent).toContain('dashboard.storagePool.fuseNotMeasured');
        expect(button().textContent).toBe('dashboard.storagePool.fuseMeasure');
        await act(async () => button().click());
        expect(post).toHaveBeenCalledWith('/api/fs/system/fuse-benchmark', undefined, { timeout: 180_000 });
        expect(onMeasured).toHaveBeenCalledWith(measured);
    });

    it('shows the numbers, the overhead against the disks, and measures again', async () => {
        await act(async () => root.render(<FusePerformancePanel pools={pools} measure={measured} onMeasured={vi.fn()} />));
        expect(host.textContent).toContain('900.0');
        expect(host.textContent).toContain('10.0%');
        expect(host.textContent).toContain('50.0%');
        expect(host.textContent).toContain('dashboard.storagePool.fuseMeasuredAt');
        expect(button().textContent).toBe('dashboard.storagePool.fuseMeasureAgain');
    });

    it('says so when the measure fails, and lets it be tried again', async () => {
        post.mockRejectedValue(new Error('503'));
        await act(async () => root.render(<FusePerformancePanel pools={pools} measure={null} onMeasured={vi.fn()} />));
        await act(async () => button().click());
        expect(host.textContent).toContain('dashboard.storagePool.fuseMeasureFailed');
        expect(button().disabled).toBe(false);
    });
});
