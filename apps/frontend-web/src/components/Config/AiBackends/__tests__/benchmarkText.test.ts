import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { benchmarkChip } from '../benchmarkText';
import type { StartupBenchmarkItem } from '../../../../types/api.generated';

// The key is the text: the chip's words are the locale's, and the figure is the item's own.
const t = ((key: string) => key) as unknown as TFunction;
const item = (patch: Partial<StartupBenchmarkItem>): StartupBenchmarkItem => ({ key: 'llm:a', enabled: true, status: 'complete', ...patch });

describe('benchmarkChip', () => {
    it('has no chip for a switched-off row, and says when a row with no item has nothing yet', () => {
        expect(benchmarkChip(t, undefined, false)).toBeNull();
        expect(benchmarkChip(t, undefined, true)?.text).toBe('settings.aiBackends.benchmark.unused');
    });

    it('shows the figure with its unit', () => {
        expect(benchmarkChip(t, item({ metric_value: 41.84, metric_label: 'tok/s' }), true)).toEqual({ tone: 'good', text: '41.8 tok/s' });
    });

    // A run measured with a time only (an image generated) was measured: it
    // shows the time, not "not measured".
    it('shows the time of a run measured without a figure', () => {
        expect(benchmarkChip(t, item({ status: 'operational', duration_ms: 12_340 }), true)).toEqual({ tone: 'good', text: '12.3 s' });
        expect(benchmarkChip(t, item({ status: 'operational' }), true)?.text).toBe('settings.aiBackends.benchmark.unused');
    });

    it('says in a word why there is no figure, the reason on hover', () => {
        expect(benchmarkChip(t, item({ reason: 'off' }), true)).toBeNull();
        expect(benchmarkChip(t, item({ reason: 'no_speed' }), true)?.text).toBe('settings.aiBackends.benchmark.noSpeed');
        expect(benchmarkChip(t, item({ status: 'error', error: 'connection refused' }), true)).toEqual({
            tone: 'bad',
            text: 'settings.aiBackends.benchmark.failed',
            detail: 'connection refused',
        });
        expect(benchmarkChip(t, item({ status: 'running' }), true)?.text).toBe('settings.aiBackends.benchmark.pending');
    });
});
