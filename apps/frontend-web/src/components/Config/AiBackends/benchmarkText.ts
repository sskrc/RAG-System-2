import type { TFunction } from 'i18next';
import type { StartupBenchmarkItem } from '../../../types/api.generated';

export type Tone = 'good' | 'bad' | 'quiet';

/**
 * One line for what the benchmark found of a row: the figure, or why there
 * is none (switched off, the server's reply had no speed, it failed, it is
 * waiting). Nothing before the first round has an item for the row.
 */
export function benchmarkChip(t: TFunction, item: StartupBenchmarkItem | undefined): { tone: Tone; text: string } | null {
    if (!item) return null;
    if (item.reason === 'off') return { tone: 'quiet', text: t('settings.aiBackends.benchmark.off') };
    if (item.reason === 'no_speed') return { tone: 'quiet', text: t('settings.aiBackends.benchmark.noSpeed') };
    if (item.error || item.status === 'error' || item.status === 'failed') {
        return { tone: 'bad', text: t('settings.aiBackends.benchmark.failed', { error: item.error ?? item.status }) };
    }
    if (typeof item.metric_value === 'number') {
        return { tone: 'good', text: `${item.metric_value.toFixed(1)} ${item.metric_label ?? ''}`.trim() };
    }
    if (item.status === 'pending' || item.status === 'running') return { tone: 'quiet', text: t('settings.aiBackends.benchmark.pending') };
    return { tone: 'quiet', text: t('settings.aiBackends.benchmark.unused') };
}
