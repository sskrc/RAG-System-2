import type { TFunction } from 'i18next';
import type { StartupBenchmarkItem } from '../../../types/api.generated';

export type Tone = 'good' | 'bad' | 'quiet';

/**
 * One short chip for what the benchmark found of a row: the figure, or a
 * word for why there is none. The longer reason (the error, the reply with
 * no speed) goes to `detail`, shown on hover. A row whose switch is off has
 * no chip: the switch in the card already says so. A row the benchmark has
 * no item for is "not measured" while its switch is on. One measured with a
 * time and no figure (an image or a song generated) shows the time: it was
 * measured. `measured` is the row's switch as the admin has it.
 */
export function benchmarkChip(
    t: TFunction,
    item: StartupBenchmarkItem | undefined,
    measured: boolean,
): { tone: Tone; text: string; detail?: string } | null {
    if (!item) return measured ? { tone: 'quiet', text: t('settings.aiBackends.benchmark.unused') } : null;
    if (item.reason === 'off') return null;
    if (item.reason === 'no_speed') {
        return { tone: 'quiet', text: t('settings.aiBackends.benchmark.noSpeed'), detail: t('settings.aiBackends.benchmark.noSpeedDetail') };
    }
    if (item.error || item.status === 'error' || item.status === 'failed') {
        return { tone: 'bad', text: t('settings.aiBackends.benchmark.failed'), detail: item.error ?? item.status };
    }
    if (typeof item.metric_value === 'number') {
        return { tone: 'good', text: `${item.metric_value.toFixed(1)} ${item.metric_label ?? ''}`.trim() };
    }
    if (item.status === 'pending' || item.status === 'running') return { tone: 'quiet', text: t('settings.aiBackends.benchmark.pending') };
    if (typeof item.duration_ms === 'number') return { tone: 'good', text: `${(item.duration_ms / 1000).toFixed(1)} s` };
    return { tone: 'quiet', text: t('settings.aiBackends.benchmark.unused') };
}
