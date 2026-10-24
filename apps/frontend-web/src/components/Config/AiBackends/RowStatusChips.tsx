import React from 'react';
import { useTranslation } from 'react-i18next';
import type { AiBackendRowStatus } from './rowStatus';
import styles from './RowStatusChips.module.css';

type Tone = 'good' | 'bad' | 'quiet';

const TONE: Record<Tone, string> = {
    good: styles.chipGood,
    bad: styles.chipBad,
    quiet: styles.chipQuiet,
};

const LIVENESS_TONE: Record<AiBackendRowStatus['liveness'], Tone> = { up: 'good', down: 'bad', unknown: 'quiet', disabled: 'quiet' };

const Chip: React.FC<{ tone: Tone; title?: string; children: React.ReactNode }> = ({ tone, title, children }) => (
    <span className={`${styles.chip} ${TONE[tone]}`} title={title}>
        <span className={styles.dot} aria-hidden="true" />
        {children}
    </span>
);

/**
 * The row's state in its header: can it be reached, is its model loaded
 * (W "行ごとの状態を出す"). The benchmark's result joins them with X1.
 * A row not saved yet has no status; it says so instead.
 */
const RowStatusChips: React.FC<{ status: AiBackendRowStatus | undefined; canUnload: boolean }> = ({ status, canUnload }) => {
    const { t } = useTranslation();
    if (!status) {
        return (
            <div className={styles.chips}>
                <Chip tone="quiet">{t('settings.aiBackends.status.unsaved')}</Chip>
            </div>
        );
    }
    return (
        <div className={styles.chips}>
            <Chip tone={LIVENESS_TONE[status.liveness]} title={status.error}>
                {t(`settings.aiBackends.status.liveness.${status.liveness}`)}
            </Chip>
            {canUnload && status.loaded !== undefined && (
                <Chip tone={status.loaded ? 'good' : 'quiet'}>
                    {t(status.loaded ? 'settings.aiBackends.status.loaded' : 'settings.aiBackends.status.unloaded')}
                </Chip>
            )}
        </div>
    );
};

export default RowStatusChips;
