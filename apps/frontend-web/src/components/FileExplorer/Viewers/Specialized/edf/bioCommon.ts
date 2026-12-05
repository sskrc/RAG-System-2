/** Small pieces the newer biosignal readers (FIFF, CNT, ABF, Spike2 ...) share. */

import type { ChannelSpec } from './biosignal';

/** A channel whose physical values are already in memory. */
export function memoryChannel(
    label: string, unit: string, fs: number, data: ArrayLike<number>, extra: Partial<ChannelSpec> = {},
): ChannelSpec {
    return {
        label, unit, fs, n: data.length, ...extra,
        samples: (i0, i1) => {
            const out = new Float32Array(i1 - i0);
            for (let i = i0; i < i1; i++) out[i - i0] = data[i];
            return out;
        },
    };
}

/** Calendar fields from a Unix time in seconds (UTC), as the EDF model wants them. */
export function dateFromUnix(sec: number) {
    const d = new Date(sec * 1000);
    if (!Number.isFinite(d.getTime())) return null;
    return {
        year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
        hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
    };
}

/** A tab-separated or "key: value" line list for the Header tab's free text. */
export const joinInfo = (parts: Array<string | undefined | null | false>): string =>
    parts.filter((p): p is string => Boolean(p)).join(' · ');
