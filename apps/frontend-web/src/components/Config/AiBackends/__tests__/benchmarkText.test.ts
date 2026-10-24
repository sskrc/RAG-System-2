import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { benchmarkChip } from '../benchmarkText';
import type { StartupBenchmarkItem } from '../../../../types/api.generated';

// The key is the text: the chip's words are the locale's, and the figure is the item's own.
const t = ((key: string, options?: { error?: string }) => (options?.error ? `${key}:${options.error}` : key)) as unknown as TFunction;
const item = (patch: Partial<StartupBenchmarkItem>): StartupBenchmarkItem => ({ key: 'llm:a', enabled: true, status: 'complete', ...patch });

describe('benchmarkChip', () => {
    it('says whether a row with no item is switched off or has nothing yet', () => {
        expect(benchmarkChip(t, undefined, false)?.text).toBe('settings.aiBackends.benchmark.off');
        expect(benchmarkChip(t, undefined, true)?.text).toBe('settings.aiBackends.benchmark.unused');
    });

    it('shows the figure with its unit', () => {
        expect(benchmarkChip(t, item({ metric_value: 41.84, metric_label: 'tok/s' }), true)).toEqual({ tone: 'good', text: '41.8 tok/s' });
    });

    it('says why there is no figure', () => {
        expect(benchmarkChip(t, item({ reason: 'off' }), true)?.text).toBe('settings.aiBackends.benchmark.off');
        expect(benchmarkChip(t, item({ reason: 'no_speed' }), true)?.text).toBe('settings.aiBackends.benchmark.noSpeed');
        expect(benchmarkChip(t, item({ status: 'error', error: 'connection refused' }), true)).toEqual({
            tone: 'bad',
            text: 'settings.aiBackends.benchmark.failed:connection refused',
        });
        expect(benchmarkChip(t, item({ status: 'running' }), true)?.text).toBe('settings.aiBackends.benchmark.pending');
    });
});
