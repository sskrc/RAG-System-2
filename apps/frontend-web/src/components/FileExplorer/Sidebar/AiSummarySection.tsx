import React from 'react';
import { Database, Loader2, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AiIndexReport } from './aiIndexTypes';
import { firstLines, getUnitPrimaryText, LINE_CLAMP_3_STYLE } from './aiIndexUtils';

interface AiSummarySectionProps {
    status: 'none' | 'queued' | 'indexing' | 'completed' | 'error';
    report: AiIndexReport | null;
    loading: boolean;
    onOpenFullIndex?: () => void;
}

const AiSummarySection: React.FC<AiSummarySectionProps> = ({ status, report, loading, onOpenFullIndex }) => {
    const { t } = useTranslation();
    const units = report?.units || [];
    const previewUnit = units.find((unit) => unit.unit_type !== 'metadata') || units[0] || null;
    const canOpenFullIndex = status === 'completed' && typeof onOpenFullIndex === 'function';

    const statusLabel = React.useMemo(() => {
        if (status === 'queued') return t('sidebar.queued');
        if (status === 'indexing') return t('sidebar.generating');
        if (status === 'error') return t('sidebar.indexError') || 'Index failed';
        if (status === 'completed') return t('sidebar.aiIndexReady') || 'Index ready';
        return t('sidebar.noSummary');
    }, [status, t]);

    const titleLabel = t('sidebar.aiSummary');
    const previewText = previewUnit
        ? firstLines(getUnitPrimaryText(previewUnit), 3)
        : '';
    const hasPreviewText = previewText !== '—';

    return (
        <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px', color: 'var(--accent-primary)' }}>
                <Database size={16} />
                <h5 style={{ fontSize: '13px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{titleLabel}</h5>
            </div>

            <div
                className="glass"
                style={{
                    padding: '14px',
                    background: 'linear-gradient(180deg, rgba(59, 130, 246, 0.08), rgba(16, 185, 129, 0.04))',
                    border: '1px solid rgba(129, 140, 248, 0.22)',
                    fontSize: '13px',
                    lineHeight: '1.6',
                    color: 'var(--text-secondary)',
                    userSelect: 'text',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px',
                }}
            >
                <button
                    type="button"
                    onClick={canOpenFullIndex ? onOpenFullIndex : undefined}
                    disabled={!canOpenFullIndex}
                    style={{
                        appearance: 'none',
                        border: '1px solid rgba(255,255,255,0.08)',
                        background: canOpenFullIndex ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.025)',
                        padding: '12px',
                        borderRadius: '12px',
                        color: 'inherit',
                        cursor: canOpenFullIndex ? 'pointer' : 'default',
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: '12px',
                        textAlign: 'left',
                    }}
                    title={canOpenFullIndex ? (t('sidebar.aiIndexOpenFull') || 'Open full index') : ''}
                >
                    <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 700, marginBottom: '4px' }}>
                            {status === 'completed' ? 'INDEX STATUS' : 'STATUS'}
                        </div>
                        <div style={{ fontSize: '13px', color: 'var(--text-primary)', fontWeight: 600 }}>
                            {loading ? t('sidebar.analyzing') : statusLabel}
                        </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0, whiteSpace: 'nowrap' }}>
                        {(status === 'queued' || status === 'indexing' || loading) && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--accent-primary)', fontWeight: 600 }}>
                                <Loader2 size={10} className="animate-spin" />
                                {status === 'queued' ? t('sidebar.queued') : t('sidebar.generating')}
                            </div>
                        )}
                        {canOpenFullIndex && (
                            <ChevronRight size={11} />
                        )}
                    </div>
                </button>

                <div
                    style={{
                        padding: '12px',
                        borderRadius: '12px',
                        background: 'rgba(0,0,0,0.18)',
                        border: '1px solid rgba(255,255,255,0.06)',
                        color: 'var(--text-primary)',
                        lineHeight: 1.7,
                        whiteSpace: 'pre-wrap',
                        overflow: 'hidden',
                    }}
                >
                    <div
                        style={{
                            color: hasPreviewText ? 'var(--text-primary)' : 'var(--text-muted)',
                            fontSize: '12px',
                            lineHeight: 1.7,
                            whiteSpace: 'pre-wrap',
                            overflow: 'hidden',
                            wordBreak: 'break-word',
                            ...LINE_CLAMP_3_STYLE,
                        }}
                    >
                        {loading
                            ? t('sidebar.analyzing')
                            : (status === 'queued'
                                ? t('sidebar.queued')
                                : (hasPreviewText
                                    ? previewText
                                    : (status === 'completed'
                                        ? (t('sidebar.aiIndexNoChunks') || 'No index chunks were found for this file.')
                                        : statusLabel)))}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default AiSummarySection;
