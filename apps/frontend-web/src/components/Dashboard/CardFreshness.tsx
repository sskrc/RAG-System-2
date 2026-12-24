import { useTranslation } from 'react-i18next';
import styles from './CardFreshness.module.css';

/** When a card's figures were read, and whether the read after that failed. */
export interface Freshness {
    at: number | null;
    failed: boolean;
}

/** The line under a card's title that says how old its figures are, so the last ones are not taken for the current ones. */
export const CardFreshness = ({ read }: { read: Freshness | undefined }) => {
    const { t } = useTranslation();
    if (!read) return null;
    const time = read.at === null ? null : new Date(read.at).toLocaleTimeString();
    if (!read.failed) return time ? <p className={styles.fresh}>{t('dashboard.freshness.at', { time })}</p> : null;
    return (
        <p className={styles.stale} role="status">
            {time ? t('dashboard.freshness.failedSince', { time }) : t('dashboard.freshness.failed')}
        </p>
    );
};
