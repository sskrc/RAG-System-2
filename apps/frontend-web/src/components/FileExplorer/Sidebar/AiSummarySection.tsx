import React from 'react';
import { Database, Loader2, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AiIndexReport } from './aiIndexTypes';
import { firstLines, getUnitPrimaryText, LINE_CLAMP_3_STYLE } from './aiIndexUtils';
import styles from './AiSummarySection.module.css';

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
            <div className={styles.header}>
                <Database size={16} />
                <h5 className={styles.title}>{titleLabel}</h5>
            </div>

            <div
                className={`glass ${styles.summaryPanel}`}
            >
                <button
                    type="button"
                    onClick={canOpenFullIndex ? onOpenFullIndex : undefined}
                    disabled={!canOpenFullIndex}
                    className={styles.statusButton}
                    style={{
                        background: canOpenFullIndex ? 'var(--surface-hover)' : 'var(--surface-color)',
                        cursor: canOpenFullIndex ? 'pointer' : 'default',
                    }}
                    title={canOpenFullIndex ? (t('sidebar.aiIndexOpenFull') || 'Open full index') : ''}
                >
                    <div className={styles.statusText}>
                        <div className={styles.statusCaption}>
                            {status === 'completed' ? 'INDEX STATUS' : 'STATUS'}
                        </div>
                        <div className={styles.statusValue}>
                            {loading ? t('sidebar.analyzing') : statusLabel}
                        </div>
                    </div>
                    <div className={styles.statusIndicators}>
                        {(status === 'queued' || status === 'indexing' || loading) && (
                            <div className={styles.progressIndicator}>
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
                    className={styles.previewPane}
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
