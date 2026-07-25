import React from 'react';
import { motion } from 'framer-motion';
import { Activity, Cpu, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';

type ServiceState = 'operational' | 'down' | 'warning' | 'not_monitored' | 'not_configured';

export interface BenchmarkItem {
    key: string;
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
                accent: '#4ade80',
                background: 'rgba(74, 222, 128, 0.08)',
                border: 'rgba(74, 222, 128, 0.24)',
            };
        case 'warning':
            return {
                accent: '#fbbf24',
                background: 'rgba(251, 191, 36, 0.08)',
                border: 'rgba(251, 191, 36, 0.24)',
            };
        case 'not_monitored':
            return {
                accent: '#94a3b8',
                background: 'rgba(148, 163, 184, 0.06)',
                border: 'rgba(148, 163, 184, 0.2)',
            };
        case 'not_configured':
            return {
                accent: '#94a3b8',
                background: 'rgba(148, 163, 184, 0.08)',
                border: 'rgba(148, 163, 184, 0.18)',
            };
        case 'down':
        default:
            return {
                accent: '#f87171',
                background: 'rgba(248, 113, 113, 0.08)',
                border: 'rgba(248, 113, 113, 0.24)',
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

const isGpuBackend = (value: string) => {
    const normalized = value.trim().toLowerCase();
    return normalized !== '' && normalized !== 'cpu' && normalized !== 'unknown';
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
    const isMobile = useIsMobile();
    const benchmarkPerformanceColors = ['#f87171', '#f59e0b', '#84cc16', '#22c55e'] as const;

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

    const describeBenchmarkLabel = (key: string) => {
        switch (key) {
            case 'ollama':
                return t('dashboard.benchmarks.items.ollama');
            case 'rag_embedding':
                return t('dashboard.benchmarks.items.ragAiEmbedding');
            case 'yomitoku':
                return t('dashboard.benchmarks.items.yomitoku');
            case 'face_detection':
                return t('dashboard.benchmarks.items.faceDetection');
            case 'whisper':
                return t('dashboard.benchmarks.items.whisper');
            default:
                return key;
        }
    };

    const formatBenchmarkDuration = (durationMs?: number) => {
        if (typeof durationMs !== 'number') return '...';
        return `${Math.round(durationMs).toLocaleString()} ms`;
    };

    const describeBenchmarkPerformance = (entry?: BenchmarkItem) => {
        if (!entry) {
            return undefined;
        }

        let score: 0 | 1 | 2 | 3 | undefined;

        if (entry.key === 'rag_embedding' && typeof entry.duration_ms === 'number') {
            const durationMs = entry.duration_ms;
            if (durationMs <= 30) {
                score = 3;
            } else if (durationMs <= 70) {
                score = 2;
            } else if (durationMs <= 160) {
                score = 1;
            } else {
                score = 0;
            }
        } else if (entry.key === 'ollama' && typeof entry.metric_value === 'number') {
            const tokensPerSec = entry.metric_value;
            if (tokensPerSec >= 100) {
                score = 3;
            } else if (tokensPerSec >= 50) {
                score = 2;
            } else if (tokensPerSec >= 30) {
                score = 1;
            } else {
                score = 0;
            }
        } else if (entry.key === 'whisper' && typeof entry.duration_ms === 'number') {
            if (entry.duration_ms <= 15_000) {
                score = 3;
            } else if (entry.duration_ms <= 30_000) {
                score = 2;
            } else if (entry.duration_ms <= 90_000) {
                score = 1;
            } else {
                score = 0;
            }
        } else {
            return undefined;
        }

        return { score };
    };

    return (
        <div
            className="glass"
            style={{
                padding: isMobile ? '16px' : '24px',
                display: 'flex',
                flexDirection: 'column',
                gap: isMobile ? '14px' : '16px',
            }}
        >
            <div
                style={{
                    display: 'flex',
                    flexDirection: isMobile ? 'column' : 'row',
                    alignItems: isMobile ? 'stretch' : 'flex-start',
                    justifyContent: 'space-between',
                    gap: '12px',
                    flexWrap: 'wrap',
                }}
            >
                <h3 style={{ fontSize: '16px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Activity size={16} />
                    {t('dashboard.benchmarks.title')}
                </h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{
                        fontSize: '11px',
                        background: 'rgba(255,255,255,0.04)',
                        color: 'var(--text-secondary)',
                        padding: '2px 8px',
                        borderRadius: '10px',
                        border: '1px solid var(--border-color)',
                    }}>
                        {overallLabel}
                    </span>
                    <span style={{
                        fontSize: '11px',
                        background: 'var(--accent-primary)',
                        color: 'white',
                        padding: '2px 8px',
                        borderRadius: '10px'
                    }}>
                        {completedCount}/{items.length || 0}
                    </span>
                </div>
            </div>
            <p style={{ color: 'var(--text-muted)', fontSize: '13px', lineHeight: 1.5 }}>
                {t('dashboard.benchmarks.subtitle')}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {items.length > 0 ? items.map((item, idx) => {
                    const palette = getServicePalette(getBenchmarkState(item));
                    const benchmarkPerformance = describeBenchmarkPerformance(item);
                    return (
                        <motion.div
                            key={item.key}
                            initial={{ opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.22, delay: idx * 0.03 }}
                            style={{
                                padding: isMobile ? '12px' : '12px 14px',
                                borderRadius: isMobile ? '14px' : '12px',
                                background: 'rgba(255,255,255,0.02)',
                                border: `1px solid ${palette.border}`,
                            }}
                        >
                            <div
                                style={{
                                    display: 'flex',
                                    flexDirection: isMobile ? 'column' : 'row',
                                    alignItems: isMobile ? 'stretch' : 'flex-start',
                                    justifyContent: 'space-between',
                                    gap: isMobile ? '10px' : '12px',
                                }}
                            >
                                <div style={{ minWidth: 0, flex: 1 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                        <span style={{ fontSize: '13px', fontWeight: 700, lineHeight: 1.3 }}>
                                            {describeBenchmarkLabel(item.key)}
                                        </span>
                                        {!item.enabled && (
                                            <span style={{
                                                fontSize: '10px',
                                                fontWeight: 700,
                                                letterSpacing: '0.04em',
                                                color: '#cbd5e1',
                                                background: 'rgba(148, 163, 184, 0.12)',
                                                border: '1px solid rgba(148, 163, 184, 0.18)',
                                                borderRadius: '999px',
                                                padding: '3px 7px',
                                            }}>
                                                {t('dashboard.benchmarks.disabled')}
                                            </span>
                                        )}
                                    </div>
                                    {item.detail && (
                                        <div style={{
                                            fontSize: '11px',
                                            color: 'var(--text-muted)',
                                            marginTop: '5px',
                                            lineHeight: 1.5,
                                            wordBreak: 'break-word',
                                        }}>
                                            {item.detail}
                                        </div>
                                    )}
                                    {item.error && (
                                        <div style={{
                                            fontSize: '11px',
                                            color: '#f87171',
                                            marginTop: '5px',
                                            lineHeight: 1.5,
                                            wordBreak: 'break-word',
                                        }}>
                                            {item.error}
                                        </div>
                                    )}
                                </div>
                                <div
                                    style={{
                                        display: 'flex',
                                        flexDirection: 'column',
                                        alignItems: isMobile ? 'flex-start' : 'flex-end',
                                        gap: '8px',
                                        flexShrink: 0,
                                        width: isMobile ? '100%' : 'auto',
                                    }}
                                >
                                    <span style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '6px',
                                        padding: '5px 10px',
                                        borderRadius: '999px',
                                        background: palette.background,
                                        border: `1px solid ${palette.border}`,
                                        color: palette.accent,
                                        fontSize: '11px',
                                        fontWeight: 700,
                                        whiteSpace: 'nowrap',
                                    }}>
                                        <span style={{
                                            width: '7px',
                                            height: '7px',
                                            borderRadius: '999px',
                                            background: palette.accent,
                                        }} />
                                        {describeBenchmarkStatus(item)}
                                    </span>
                                    <div
                                        style={{
                                            display: 'flex',
                                            gap: '6px',
                                            flexWrap: 'wrap',
                                            justifyContent: isMobile ? 'flex-start' : 'flex-end',
                                            width: '100%',
                                        }}
                                    >
                                        {item.binary && (
                                            <span
                                                title={item.binary}
                                                style={{
                                                    fontSize: '10px',
                                                    fontWeight: 700,
                                                    letterSpacing: '0.04em',
                                                    color: '#cbd5e1',
                                                    background: 'rgba(255,255,255,0.04)',
                                                    border: '1px solid rgba(255,255,255,0.08)',
                                                    borderRadius: '999px',
                                                    padding: '4px 8px',
                                                    whiteSpace: 'nowrap',
                                                    maxWidth: isMobile ? '100%' : '220px',
                                                    overflow: 'hidden',
                                                    textOverflow: 'ellipsis',
                                                }}
                                            >
                                                {formatBinaryLabel(item.binary)}
                                            </span>
                                        )}
                                        {item.backend && (
                                            <span
                                                title={`${t('dashboard.benchmarks.device')}: ${item.backend}`}
                                                style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '4px',
                                                    fontSize: '10px',
                                                    fontWeight: 700,
                                                    letterSpacing: '0.04em',
                                                    color: isGpuBackend(item.backend) ? '#86efac' : '#cbd5e1',
                                                    background: isGpuBackend(item.backend)
                                                        ? 'rgba(74, 222, 128, 0.08)'
                                                        : 'rgba(255,255,255,0.04)',
                                                    border: isGpuBackend(item.backend)
                                                        ? '1px solid rgba(74, 222, 128, 0.24)'
                                                        : '1px solid rgba(255,255,255,0.08)',
                                                    borderRadius: '999px',
                                                    padding: '4px 8px',
                                                    whiteSpace: 'nowrap',
                                                    maxWidth: isMobile ? '100%' : undefined,
                                                }}
                                            >
                                                {isGpuBackend(item.backend) ? <Zap size={10} /> : <Cpu size={10} />}
                                                {item.backend.toUpperCase()}
                                            </span>
                                        )}
                                        {typeof item.duration_ms === 'number' && (
                                            <span style={{
                                                fontSize: '10px',
                                                fontWeight: 700,
                                                letterSpacing: '0.04em',
                                                color: '#cbd5e1',
                                                background: 'rgba(255,255,255,0.04)',
                                                border: '1px solid rgba(255,255,255,0.08)',
                                                borderRadius: '999px',
                                                padding: '4px 8px',
                                                whiteSpace: 'nowrap',
                                                maxWidth: isMobile ? '100%' : undefined,
                                            }}>
                                                {formatBenchmarkDuration(item.duration_ms)}
                                            </span>
                                        )}
                                        {typeof item.metric_value === 'number' && item.metric_label && (
                                            <span style={{
                                                fontSize: '10px',
                                                fontWeight: 700,
                                                letterSpacing: '0.04em',
                                                color: '#cbd5e1',
                                                background: 'rgba(255,255,255,0.04)',
                                                border: '1px solid rgba(255,255,255,0.08)',
                                                borderRadius: '999px',
                                                padding: '4px 8px',
                                                whiteSpace: 'nowrap',
                                                maxWidth: isMobile ? '100%' : undefined,
                                            }}>
                                                {item.metric_value.toFixed(1)} {item.metric_label}
                                            </span>
                                        )}
                                    </div>
                                    {benchmarkPerformance && (
                                        <div
                                            style={{
                                                display: 'flex',
                                                justifyContent: isMobile ? 'flex-start' : 'flex-end',
                                                marginTop: '8px',
                                                width: '100%',
                                            }}
                                        >
                                            <div
                                                style={{
                                                    display: 'grid',
                                                    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                                                    gap: '4px',
                                                    width: isMobile ? '100%' : '160px',
                                                }}
                                            >
                                                {benchmarkPerformanceColors.map((color, tierIdx) => {
                                                    const active = benchmarkPerformance.score === tierIdx;
                                                    return (
                                                        <span
                                                            key={tierIdx}
                                                            aria-hidden="true"
                                                            style={{
                                                                height: '8px',
                                                                borderRadius: tierIdx === 0
                                                                    ? '999px 0 0 999px'
                                                                    : tierIdx === benchmarkPerformanceColors.length - 1
                                                                        ? '0 999px 999px 0'
                                                                        : '0',
                                                                background: active
                                                                    ? color
                                                                    : 'rgba(255, 255, 255, 0.12)',
                                                                boxShadow: active
                                                                    ? `0 0 0 1px ${color}33, 0 0 10px ${color}22`
                                                                    : 'none',
                                                            }}
                                                        />
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </motion.div>
                    );
                }) : (
                    <p style={{ color: 'var(--text-muted)', fontSize: '13px' }}>{t('dashboard.benchmarks.empty')}</p>
                )}
            </div>
        </div>
    );
};

export default BenchmarkCard;
