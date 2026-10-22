export const BENCHMARK_PERFORMANCE_COLORS = [
    'var(--perf-1)',
    'var(--perf-2)',
    'var(--perf-3)',
    'var(--perf-4)',
] as const;

export interface BenchmarkPerformanceEntryLike {
    key: string;
    duration_ms?: number | null;
    metric_value?: number | null;
}

export type BenchmarkPerformanceScore = 0 | 1 | 2 | 3;

const scoreLowerIsBetter = (value: number, thresholds: readonly [number, number, number]): BenchmarkPerformanceScore => {
    if (value <= thresholds[0]) {
        return 3;
    }
    if (value <= thresholds[1]) {
        return 2;
    }
    if (value <= thresholds[2]) {
        return 1;
    }
    return 0;
};

const scoreHigherIsBetter = (value: number, thresholds: readonly [number, number, number]): BenchmarkPerformanceScore => {
    if (value >= thresholds[0]) {
        return 3;
    }
    if (value >= thresholds[1]) {
        return 2;
    }
    if (value >= thresholds[2]) {
        return 1;
    }
    return 0;
};

export const describeBenchmarkPerformance = (entry?: BenchmarkPerformanceEntryLike) => {
    if (!entry) {
        return undefined;
    }

    let score: BenchmarkPerformanceScore | undefined;

    // One item per LLM model row (`llm:<row id>`); they all score on
    // tokens/sec, as the single `ollama` item used to.
    if (entry.key.startsWith('llm:')) {
        return typeof entry.metric_value === 'number'
            ? { score: scoreHigherIsBetter(entry.metric_value, [100, 50, 30]) }
            : undefined;
    }

    switch (entry.key) {
        case 'rag_embedding':
            if (typeof entry.duration_ms === 'number') {
                score = scoreLowerIsBetter(entry.duration_ms, [30, 70, 160]);
            }
            break;
        case 'ollama':
        case 'openai':
        case 'anthropic':
            if (typeof entry.metric_value === 'number') {
                score = scoreHigherIsBetter(entry.metric_value, [100, 50, 30]);
            }
            break;
        case 'image_upscale':
            if (typeof entry.duration_ms === 'number') {
                score = scoreLowerIsBetter(entry.duration_ms, [2_000, 5_000, 12_000]);
            }
            break;
        case 'whisper':
            if (typeof entry.duration_ms === 'number') {
                score = scoreLowerIsBetter(entry.duration_ms, [15_000, 30_000, 90_000]);
            }
            break;
        case 'face_detection':
            if (typeof entry.duration_ms === 'number') {
                score = scoreLowerIsBetter(entry.duration_ms, [300, 600, 900]);
            }
            break;
        case 'photo_embedding':
            // 8 queries in one request: what a search pays before Qdrant is asked.
            if (typeof entry.duration_ms === 'number') {
                score = scoreLowerIsBetter(entry.duration_ms, [150, 400, 1_000]);
            }
            break;
        case 'yomitoku':
            if (typeof entry.duration_ms === 'number') {
                score = scoreLowerIsBetter(entry.duration_ms, [4_000, 7_000, 10_000]);
            }
            break;
        default:
            return undefined;
    }

    if (score === undefined) {
        return undefined;
    }

    return { score };
};
