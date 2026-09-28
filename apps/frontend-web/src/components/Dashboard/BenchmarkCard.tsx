import React from 'react';
import { motion } from 'framer-motion';
import { Activity, Cpu, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BENCHMARK_PERFORMANCE_COLORS, describeBenchmarkPerformance } from './benchmarkPerformance';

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
            className="glass"
            style={{
                padding: 'var(--pad-panel)',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--gap-section)',
                minWidth: 0,
                width: '100%',
                maxWidth: '100%',
            }}
        >
            <div className="bench-head"
                style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 'var(--space-5)',
                    flexWrap: 'wrap',
                }}
            >
                <h3 style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                    <Activity size={16} />
                    {t('dashboard.benchmarks.title')}
                </h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                    <span style={{
                        fontSize: 'var(--text-2)',
                        background: 'var(--surface-hover)',
                        color: 'var(--text-secondary)',
                        padding: 'var(--space-1) var(--space-4)',
                        borderRadius: 'var(--radius-2)',
                        border: '1px solid var(--border-color)',
                    }}>
                        {overallLabel}
                    </span>
                    <span style={{
                        fontSize: 'var(--text-2)',
                        background: 'var(--accent-solid)',
                        color: 'var(--text-on-accent)',
                        padding: 'var(--space-1) var(--space-4)',
                        borderRadius: 'var(--radius-2)'
                    }}>
                        {completedCount}/{items.length || 0}
                    </span>
                </div>
            </div>
            <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)', lineHeight: 'var(--leading-normal)' }}>
                {t('dashboard.benchmarks.subtitle')}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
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
                            style={{
                                padding: 'var(--space-5)',
                                borderRadius: 'var(--radius-3)',
                                background: 'var(--surface-color)',
                                border: `1px solid ${palette.border}`,
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 'var(--space-4)',
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 'var(--space-5)', flexWrap: 'wrap' }}>
                                <div style={{ minWidth: 0, flex: 1 }}>
                                    <span style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)', lineHeight: 'var(--leading-tight)', wordBreak: 'break-word' }}>
                                        {describeBenchmarkLabel(item)}
                                    </span>
                                </div>
                                <span style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 'var(--space-3)',
                                    padding: 'var(--space-2) var(--space-4)',
                                    borderRadius: 'var(--radius-pill)',
                                    background: palette.background,
                                    border: `1px solid ${palette.border}`,
                                    color: palette.accent,
                                    fontSize: 'var(--text-2)',
                                    fontWeight: 'var(--weight-bold)',
                                    whiteSpace: 'nowrap',
                                    flexShrink: 0,
                                }}>
                                    <span style={{
                                        width: '7px',
                                        height: '7px',
                                        borderRadius: 'var(--radius-pill)',
                                        background: palette.accent,
                                    }} />
                                    {describeBenchmarkStatus(item)}
                                </span>
                            </div>
                            {shouldShowDevice && item.backend && (
                                <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                                    <span
                                        title={item.backend}
                                        aria-label={item.backend}
                                        className="ui-text-ellipsis bench-name"
                                        style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 'var(--space-3)',
                                            padding: 'var(--space-2) var(--space-4)',
                                            borderRadius: 'var(--radius-pill)',
                                            background: devicePalette?.background,
                                            border: `1px solid ${devicePalette?.border}`,
                                            color: devicePalette?.accent,
                                            fontSize: 'var(--text-2)',
                                            fontWeight: 'var(--weight-bold)',
                                            letterSpacing: '0.04em',
                                        }}
                                    >
                                        {isAcceleratedBackend(item.backend) ? <Zap size={10} /> : <Cpu size={10} />}
                                        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                            {formatBenchmarkDeviceLabel(item.backend)}
                                        </span>
                                    </span>
                                </div>
                            )}
                            {item.detail && (
                                <div style={{
                                    fontSize: 'var(--text-2)',
                                    color: 'var(--text-muted)',
                                    lineHeight: 'var(--leading-normal)',
                                    wordBreak: 'break-word',
                                }}>
                                    {item.detail}
                                </div>
                            )}
                            {item.error && (
                                <div style={{
                                    fontSize: 'var(--text-2)',
                                    color: 'var(--danger)',
                                    lineHeight: 'var(--leading-normal)',
                                    wordBreak: 'break-word',
                                }}>
                                    {item.error}
                                </div>
                            )}
                            <div
                                style={{
                                    display: 'flex',
                                    gap: 'var(--space-3)',
                                    flexWrap: 'wrap',
                                    justifyContent: 'flex-end',
                                    width: '100%',
                                }}
                            >
                                {item.binary && (
                                    <span
                                        title={item.binary}
                                        className="ui-text-ellipsis bench-binary"
                                        style={{
                                            fontSize: 'var(--text-1)',
                                            fontWeight: 'var(--weight-bold)',
                                            letterSpacing: '0.04em',
                                            color: 'var(--text-secondary)',
                                            background: 'var(--surface-hover)',
                                            border: '1px solid var(--border-color)',
                                            borderRadius: 'var(--radius-pill)',
                                            padding: 'var(--space-2) var(--space-4)',
                                        }}
                                    >
                                        {formatBinaryLabel(item.binary)}
                                    </span>
                                )}
                                {typeof item.duration_ms === 'number' && (
                                    <span className="bench-value" style={{
                                        fontSize: 'var(--text-1)',
                                        fontWeight: 'var(--weight-bold)',
                                        letterSpacing: '0.04em',
                                        color: 'var(--text-secondary)',
                                        background: 'var(--surface-hover)',
                                        border: '1px solid var(--border-color)',
                                        borderRadius: 'var(--radius-pill)',
                                        padding: 'var(--space-2) var(--space-4)',
                                        whiteSpace: 'nowrap',
                                    }}>
                                        {formatBenchmarkDuration(item.duration_ms)}
                                    </span>
                                )}
                                {typeof item.metric_value === 'number' && item.metric_label && (
                                    <span className="bench-value" style={{
                                        fontSize: 'var(--text-1)',
                                        fontWeight: 'var(--weight-bold)',
                                        letterSpacing: '0.04em',
                                        color: 'var(--text-secondary)',
                                        background: 'var(--surface-hover)',
                                        border: '1px solid var(--border-color)',
                                        borderRadius: 'var(--radius-pill)',
                                        padding: 'var(--space-2) var(--space-4)',
                                        whiteSpace: 'nowrap',
                                    }}>
                                        {item.metric_value.toFixed(1)} {item.metric_label}
                                    </span>
                                )}
                            </div>
                            {benchmarkPerformance && (
                                <div style={{ width: '100%' }}>
                                    <div
                                        style={{
                                            display: 'grid',
                                            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                                            gap: 'var(--space-2)',
                                            width: '100%',
                                        }}
                                    >
                                        {BENCHMARK_PERFORMANCE_COLORS.map((color, tierIdx) => {
                                            const active = benchmarkPerformance.score === tierIdx;
                                            return (
                                                <span
                                                    key={tierIdx}
                                                    aria-hidden="true"
                                                    title={benchmarkPerformanceLabels[tierIdx]}
                                                    aria-label={benchmarkPerformanceLabels[tierIdx]}
                                                    style={{
                                                        height: '8px',
                                                        borderRadius: tierIdx === 0
                                                            ? 'var(--radius-pill) 0 0 var(--radius-pill)'
                                                            : tierIdx === BENCHMARK_PERFORMANCE_COLORS.length - 1
                                                                ? '0 var(--radius-pill) var(--radius-pill) 0'
                                                                : '0',
                                                        cursor: 'help',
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
                    <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{t('dashboard.benchmarks.empty')}</p>
                )}
            </div>
        </div>
    );
};

export default BenchmarkCard;
