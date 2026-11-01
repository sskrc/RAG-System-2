import React from 'react';
import { useTranslation } from 'react-i18next';
import type { AiBackendRowStatus } from './rowStatus';
import { benchmarkChip } from './benchmarkText';
import type { Tone } from './benchmarkText';
import styles from './RowStatusCells.module.css';

const TONE: Record<Tone, string> = {
    good: styles.good,
    bad: styles.bad,
    quiet: styles.quiet,
};

const LIVENESS_TONE: Record<AiBackendRowStatus['liveness'], Tone> = { up: 'good', down: 'bad', unknown: 'quiet', disabled: 'quiet' };

/**
 * One cell of the rows' table. The label is the column's heading: hidden on a
 * wide screen (the table's head says it) but read out, and shown above the
 * value on a narrow one, where the cells wrap.
 */
export const Cell: React.FC<{ label: string; className?: string; children: React.ReactNode }> = ({ label, className, children }) => (
    <div className={`${styles.cell} ${className ?? ''}`}>
        <span className={styles.cellLabel}>{label}</span>
        <span className={styles.cellValue}>{children}</span>
    </div>
);

/** A state with its dot: the rows' cells and the router's kinds read the same way. */
export const State: React.FC<{ tone: Tone; title?: string; children: React.ReactNode }> = ({ tone, title, children }) => (
    <span className={`${styles.state} ${TONE[tone]}`} title={title}>
        <span className={styles.dot} aria-hidden="true" />
        {children}
    </span>
);

const None: React.FC = () => <span className={styles.none}>—</span>;

/**
 * The row's state as three cells of its line (W "行ごとの状態を出す"): can it be
 * reached, is its model loaded, what the benchmark found. A cell that does not
 * apply (no model to unload, the benchmark switched off) is a dash. A row not
 * saved yet has no state; one cell across the three says so.
 */
const RowStatusCells: React.FC<{
    status: AiBackendRowStatus | undefined;
    canUnload: boolean;
    measured: boolean;
    /** Whether there is a benchmark cell; the AI-Router's admin screen has none. */
    benchmark?: boolean;
}> = ({ status, canUnload, measured, benchmark: showBenchmark = true }) => {
    const { t } = useTranslation();
    if (!status) {
        return (
            <Cell label={t('settings.aiBackends.columns.liveness')} className={styles.cellUnsaved}>
                <span className={styles.none}>{t('settings.aiBackends.status.unsaved')}</span>
            </Cell>
        );
    }
    const benchmark = benchmarkChip(t, status.benchmark, measured);
    return (
        <>
            <Cell label={t('settings.aiBackends.columns.liveness')}>
                <State tone={LIVENESS_TONE[status.liveness]} title={status.error}>
                    {t(`settings.aiBackends.status.liveness.${status.liveness}`)}
                </State>
            </Cell>
            <Cell label={t('settings.aiBackends.columns.loaded')}>
                {canUnload && status.loaded !== undefined ? (
                    <State tone={status.loaded ? 'good' : 'quiet'}>
                        {t(status.loaded ? 'settings.aiBackends.status.loaded' : 'settings.aiBackends.status.unloaded')}
                    </State>
                ) : <None />}
            </Cell>
            {showBenchmark && (
                <Cell label={t('settings.aiBackends.columns.benchmark')}>
                    {benchmark ? <State tone={benchmark.tone} title={benchmark.detail}>{benchmark.text}</State> : <None />}
                </Cell>
            )}
        </>
    );
};

export default RowStatusCells;
