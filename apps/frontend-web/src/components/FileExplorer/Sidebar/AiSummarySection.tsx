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
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', marginBottom: 'var(--space-5)', color: 'var(--accent-primary)' }}>
                <Database size={16} />
                <h5 style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{titleLabel}</h5>
            </div>

            <div
                className="glass"
                style={{
                    padding: 'var(--space-5)',
                    background: 'linear-gradient(180deg, var(--info-soft), var(--success-soft))',
                    border: '1px solid var(--accent-border)',
                    fontSize: 'var(--text-3)',
                    lineHeight: 'var(--leading-normal)',
                    color: 'var(--text-secondary)',
                    userSelect: 'text',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--space-5)',
                }}
            >
                <button
                    type="button"
                    onClick={canOpenFullIndex ? onOpenFullIndex : undefined}
                    disabled={!canOpenFullIndex}
                    style={{
                        appearance: 'none',
                        border: '1px solid var(--border-color)',
                        background: canOpenFullIndex ? 'var(--surface-hover)' : 'var(--surface-color)',
                        padding: 'var(--space-5)',
                        borderRadius: 'var(--radius-3)',
                        color: 'inherit',
                        cursor: canOpenFullIndex ? 'pointer' : 'default',
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: 'var(--space-5)',
                        textAlign: 'left',
                    }}
                    title={canOpenFullIndex ? (t('sidebar.aiIndexOpenFull') || 'Open full index') : ''}
                >
                    <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', fontWeight: 'var(--weight-bold)', marginBottom: 'var(--space-2)' }}>
                            {status === 'completed' ? 'INDEX STATUS' : 'STATUS'}
                        </div>
                        <div style={{ fontSize: 'var(--text-3)', color: 'var(--text-primary)', fontWeight: 'var(--weight-semibold)' }}>
                            {loading ? t('sidebar.analyzing') : statusLabel}
                        </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexShrink: 0, whiteSpace: 'nowrap' }}>
                        {(status === 'queued' || status === 'indexing' || loading) && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', fontSize: 'var(--text-2)', color: 'var(--accent-primary)', fontWeight: 'var(--weight-semibold)' }}>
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
                        padding: 'var(--space-5)',
                        borderRadius: 'var(--radius-3)',
                        background: 'var(--bar-sunken)',
                        border: '1px solid var(--border-color)',
                        color: 'var(--text-primary)',
                        lineHeight: 'var(--leading-loose)',
                        whiteSpace: 'pre-wrap',
                        overflow: 'hidden',
                    }}
                >
                    <div
                        style={{
                            color: hasPreviewText ? 'var(--text-primary)' : 'var(--text-muted)',
                            fontSize: 'var(--text-2)',
                            lineHeight: 'var(--leading-loose)',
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
