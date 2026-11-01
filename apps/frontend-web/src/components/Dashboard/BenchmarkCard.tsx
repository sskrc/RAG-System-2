import React from 'react';
import { motion } from 'framer-motion';
import { Activity, Cpu, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BENCHMARK_PERFORMANCE_COLORS, describeBenchmarkPerformance } from './benchmarkPerformance';
import styles from './BenchmarkCard.module.css';
import type { ServiceState } from './serviceState';
import type { StartupBenchmarkItem } from '@rag-system/ai-types/aiApi';


/** One startup benchmark as `/ai/status` reports it (aiApi.generated.ts). */
export type BenchmarkItem = StartupBenchmarkItem;

/** The tone class of a state (the colours are in the CSS module). */
const toneClass = (state: ServiceState): string => {
    switch (state) {
        case 'operational':
            return styles.toneOperational;
        case 'warning':
            return styles.toneWarning;
        case 'not_monitored':
            return styles.toneMuted;
        case 'not_configured':
            return styles.toneNone;
        case 'down':
        default:
            return styles.toneDown;
    }
};

const getBenchmarkState = (entry?: BenchmarkItem): ServiceState => {
    if (!entry) return 'not_monitored';
    const status = (entry.status || '').trim().toLowerCase();
    if (status === 'disabled') return 'not_configured';
    if (status === 'running' || status === 'pending') return 'warning';
    if (status === 'operational' || status === 'complete') return 'operational';
    if (status === 'error' || status === 'failed') return 'down';
    return entry.enabled === false ? 'not_configured' : 'warning';
};

const isAcceleratedBackend = (value: string) => {
    const normalized = value.trim().toLowerCase();
    return normalized !== '' && normalized !== 'cpu' && normalized !== 'unknown';
};

const formatBenchmarkDeviceLabel = (value: string) => {
    const normalized = value.trim();
    switch (normalized.toLowerCase()) {
        case 'cpu':
            return 'CPU';
        case 'cuda':
            return 'CUDA';
        case 'cuda-modern':
            return 'CUDA modern';
        case 'cuda-legacy':
            return 'CUDA legacy';
        case 'hip':
            return 'HIP';
        case 'openvino':
            return 'OpenVINO';
        case 'vulkan':
            return 'Vulkan';
        default:
            return normalized.toUpperCase();
    }
};

const deviceToneClass = (value: string): string => (isAcceleratedBackend(value) ? styles.toneOperational : styles.toneInfo);

/** One class per step of the performance meter (the ramp's colour is in the CSS module). */
const TIER_CLASSES = [styles.tier0, styles.tier1, styles.tier2, styles.tier3] as const;

const formatBinaryLabel = (value: string) => {
    const normalized = value.split('\\').join('/');
    const marker = 'prebuilt-binaries/';
    const index = normalized.lastIndexOf(marker);
    if (index >= 0) {
        return normalized.slice(index);
    }
    return normalized;
};

const BenchmarkCard: React.FC<{
    items: BenchmarkItem[];
    overallLabel: string;
    completedCount: number;
}> = ({ items, overallLabel, completedCount }) => {
    const { t } = useTranslation();
    const benchmarkPerformanceLabels = [
        t('dashboard.benchmarks.performance.slow'),
        t('dashboard.benchmarks.performance.normal'),
        t('dashboard.benchmarks.performance.comfortable'),
        t('dashboard.benchmarks.performance.verySmooth'),
    ] as const;

    const describeBenchmarkStatus = (entry?: BenchmarkItem) => {
        if (!entry) return '...';
        const status = (entry.status || '').trim().toLowerCase();
        switch (status) {
            case 'operational':
                return t('dashboard.benchmarks.completed');
            case 'running':
                return t('dashboard.benchmarks.running');
            case 'pending':
                return t('dashboard.benchmarks.pending');
            case 'disabled':
                // The admin switched the row's benchmark off, or the feature is off.
                return entry.reason === 'off' ? t('dashboard.benchmarks.off') : t('dashboard.benchmarks.disabled');
            case 'error':
            case 'failed':
                return t('dashboard.benchmarks.error');
            case 'complete':
                return t('dashboard.benchmarks.complete');
            default:
                return status || t('dashboard.benchmarks.pending');
        }
    };

    const describeBenchmarkLabel = (item: BenchmarkItem) => {
        const label = (item.label || '').trim();
        if (label) return label;
        switch (item.key) {
            case 'ollama':
                return t('dashboard.benchmarks.items.ollama');
            case 'openai':
                return t('dashboard.benchmarks.items.openai');
            case 'anthropic':
                return t('dashboard.benchmarks.items.anthropic');
            case 'rag_embedding':
                return t('dashboard.benchmarks.items.ragAiEmbedding');
            case 'yomitoku':
                return t('dashboard.benchmarks.items.yomitoku');
            case 'face_detection':
                return t('dashboard.benchmarks.items.faceDetection');
            case 'photo_embedding':
                return t('dashboard.benchmarks.items.photoEmbedding');
            case 'image_upscale':
                return t('dashboard.benchmarks.items.imageUpscale');
            case 'whisper':
                return t('dashboard.benchmarks.items.whisper');
            default:
                return item.key;
        }
    };

    const formatBenchmarkDuration = (durationMs?: number) => {
        if (typeof durationMs !== 'number') return '...';
        return `${Math.round(durationMs).toLocaleString()} ms`;
    };

    return (
        <div
            className={`glass ${styles.panel}`}
        >
            <div className={`bench-head ${styles.header}`}
            >
                <h3 className={styles.title}>
                    <Activity size={16} />
                    {t('dashboard.benchmarks.title')}
                </h3>
                <div className={styles.headerBadges}>
                    <span className={styles.overallBadge}>
                        {overallLabel}
                    </span>
                    <span className={styles.progressBadge}>
                        {completedCount}/{items.length || 0}
                    </span>
                </div>
            </div>
            <p className={styles.subtitle}>
                {t('dashboard.benchmarks.subtitle')}
            </p>
            <div className={styles.itemList}>
                {items.length > 0 ? items.map((item, idx) => {
                    const tone = toneClass(getBenchmarkState(item));
                    const shouldShowDevice = item.key !== 'image_upscale' && !!item.backend;
                    const benchmarkPerformance = describeBenchmarkPerformance(item);
                    return (
                        <motion.div
                            key={item.key}
                            initial={{ opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.22, delay: idx * 0.03 }}
                            className={`${styles.itemCard} ${tone}`}
                        >
                            <div className={styles.itemHeader}>
                                <div className={styles.itemLabelColumn}>
                                    <span className={styles.itemLabel}>
                                        {describeBenchmarkLabel(item)}
                                    </span>
                                </div>
                                <span className={styles.statusPill}>
                                    <span className={styles.statusDot} />
                                    {describeBenchmarkStatus(item)}
                                </span>
                            </div>
                            {shouldShowDevice && item.backend && (
                                <div className={styles.deviceRow}>
                                    <span
                                        title={item.backend}
                                        aria-label={item.backend}
                                        className={`ui-text-ellipsis bench-name ${styles.deviceBadge} ${deviceToneClass(item.backend)}`}
                                    >
                                        {isAcceleratedBackend(item.backend) ? <Zap size={10} /> : <Cpu size={10} />}
                                        <span className={styles.deviceLabel}>
                                            {formatBenchmarkDeviceLabel(item.backend)}
                                        </span>
                                    </span>
                                </div>
                            )}
                            {item.detail && (
                                <div className={styles.itemDetail}>
                                    {item.detail}
                                </div>
                            )}
                            {item.error && (
                                <div className={styles.itemError}>
                                    {item.error}
                                </div>
                            )}
                            {item.billed && (
                                <div className={styles.billedNote}>
                                    {t('dashboard.benchmarks.billed')}
                                </div>
                            )}
                            {item.reason === 'no_speed' && (
                                <div className={styles.itemDetail}>
                                    {t('dashboard.benchmarks.noSpeed')}
                                </div>
                            )}
                            <div
                                className={styles.metaRow}
                            >
                                {item.binary && (
                                    <span
                                        title={item.binary}
                                        className={`ui-text-ellipsis bench-binary ${styles.binaryTag}`}
                                    >
                                        {formatBinaryLabel(item.binary)}
                                    </span>
                                )}
                                {typeof item.duration_ms === 'number' && (
                                    <span className={`bench-value ${styles.valueTag}`}>
                                        {formatBenchmarkDuration(item.duration_ms)}
                                    </span>
                                )}
                                {typeof item.metric_value === 'number' && item.metric_label && (
                                    <span className={`bench-value ${styles.valueTag}`}>
                                        {item.metric_value.toFixed(1)} {item.metric_label}
                                    </span>
                                )}
                            </div>
                            {benchmarkPerformance && (
                                <div className={styles.performance}>
                                    <div
                                        className={styles.performanceTiers}
                                    >
                                        {BENCHMARK_PERFORMANCE_COLORS.map((_, tierIdx) => {
                                            const active = benchmarkPerformance.score === tierIdx;
                                            return (
                                                <span
                                                    key={tierIdx}
                                                    aria-hidden="true"
                                                    title={benchmarkPerformanceLabels[tierIdx]}
                                                    aria-label={benchmarkPerformanceLabels[tierIdx]}
                                                    className={`${styles.performanceTier} ${TIER_CLASSES[tierIdx]} ${tierIdx === 0 ? styles.performanceTierFirst : tierIdx === BENCHMARK_PERFORMANCE_COLORS.length - 1 ? styles.performanceTierLast : styles.performanceTierMiddle} ${active ? styles.performanceTierActive : styles.performanceTierIdle}`}
                                                />
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                        </motion.div>
                    );
                }) : (
                    <p className={styles.emptyNote}>{t('dashboard.benchmarks.empty')}</p>
                )}
            </div>
        </div>
    );
};

export default BenchmarkCard;
