import React from 'react';
import { motion } from 'framer-motion';
import { Activity, Cpu, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BENCHMARK_PERFORMANCE_COLORS, describeBenchmarkPerformance } from './benchmarkPerformance';
import styles from './BenchmarkCard.module.css';

type ServiceState = 'operational' | 'down' | 'warning' | 'not_monitored' | 'not_configured';

export interface BenchmarkItem {
    key: string;
    /// Display name for items whose key the switch below does not know:
    /// the LLM items are one per model row, so the row names itself.
    label?: string | null;
    enabled?: boolean;
    status?: string;
    binary?: string | null;
    backend?: string | null;
    duration_ms?: number;
    metric_label?: string | null;
    metric_value?: number | null;
    detail?: string | null;
    error?: string | null;
}

const getServicePalette = (state: ServiceState) => {
    switch (state) {
        case 'operational':
            return {
                accent: 'var(--success)',
                background: 'var(--success-soft)',
                border: 'var(--success-border)',
            };
        case 'warning':
            return {
                accent: 'var(--warning)',
                background: 'var(--warning-soft)',
                border: 'var(--warning-border)',
            };
        case 'not_monitored':
            return {
                accent: 'var(--text-secondary)',
                background: 'var(--surface-hover)',
                border: 'var(--border-strong)',
            };
        case 'not_configured':
            return {
                accent: 'var(--text-secondary)',
                background: 'var(--surface-active)',
                border: 'var(--border-strong)',
            };
        case 'down':
        default:
            return {
                accent: 'var(--danger)',
                background: 'var(--danger-soft)',
                border: 'var(--danger-border)',
            };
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

const getBenchmarkDevicePalette = (value: string) => {
    if (isAcceleratedBackend(value)) {
        return {
            accent: 'var(--success)',
            background: 'var(--success-soft)',
            border: 'var(--success-border)',
        };
    }

    return {
        accent: 'var(--info)',
        background: 'var(--info-soft)',
        border: 'var(--info-border)',
    };
};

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
                return t('dashboard.benchmarks.disabled');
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
                    const palette = getServicePalette(getBenchmarkState(item));
                    const shouldShowDevice = item.key !== 'image_upscale' && !!item.backend;
                    const devicePalette = shouldShowDevice && item.backend ? getBenchmarkDevicePalette(item.backend) : null;
                    const benchmarkPerformance = describeBenchmarkPerformance(item);
                    return (
                        <motion.div
                            key={item.key}
                            initial={{ opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.22, delay: idx * 0.03 }}
                            className={styles.itemCard}
                            style={{
                                borderRadius: 'var(--radius-3)',
                                border: `1px solid ${palette.border}`,
                            }}
                        >
                            <div className={styles.itemHeader}>
                                <div className={styles.itemLabelColumn}>
                                    <span className={styles.itemLabel}>
                                        {describeBenchmarkLabel(item)}
                                    </span>
                                </div>
                                <span className={styles.statusPill} style={{
                                    borderRadius: 'var(--radius-pill)',
                                    background: palette.background,
                                    border: `1px solid ${palette.border}`,
                                    color: palette.accent,
                                }}>
                                    <span className={styles.statusDot} style={{
                                        background: palette.accent,
                                    }} />
                                    {describeBenchmarkStatus(item)}
                                </span>
                            </div>
                            {shouldShowDevice && item.backend && (
                                <div className={styles.deviceRow}>
                                    <span
                                        title={item.backend}
                                        aria-label={item.backend}
                                        className={`ui-text-ellipsis bench-name ${styles.deviceBadge}`}
                                        style={{
                                            borderRadius: 'var(--radius-pill)',
                                            background: devicePalette?.background,
                                            border: `1px solid ${devicePalette?.border}`,
                                            color: devicePalette?.accent,
                                        }}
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
                                        {BENCHMARK_PERFORMANCE_COLORS.map((color, tierIdx) => {
                                            const active = benchmarkPerformance.score === tierIdx;
                                            return (
                                                <span
                                                    key={tierIdx}
                                                    aria-hidden="true"
                                                    title={benchmarkPerformanceLabels[tierIdx]}
                                                    aria-label={benchmarkPerformanceLabels[tierIdx]}
                                                    className={styles.performanceTier}
                                                    style={{
                                                        borderRadius: tierIdx === 0
                                                            ? 'var(--radius-pill) 0 0 var(--radius-pill)'
                                                            : tierIdx === BENCHMARK_PERFORMANCE_COLORS.length - 1
                                                                ? '0 var(--radius-pill) var(--radius-pill) 0'
                                                                : '0',
                                                        background: active
                                                            ? color
                                                            : 'var(--surface-active)',
                                                        // color-mix, not `${color}33`: the ramp is a token now,
                                                        // and a hex suffix on `var(--perf-n)` is not a colour.
                                                        boxShadow: active
                                                            ? `0 0 0 1px color-mix(in srgb, ${color} 20%, transparent), 0 0 10px color-mix(in srgb, ${color} 13%, transparent)`
                                                            : 'none',
                                                    }}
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
