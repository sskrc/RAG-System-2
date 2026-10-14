import React from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import styles from './BackendOffline.module.css';

interface BackendOfflineProps {
    onRetry: () => void;
    loading?: boolean;
}

const BackendOffline: React.FC<BackendOfflineProps> = ({ onRetry, loading }) => {
    const { t } = useTranslation();

    return (
        <div className={styles.offlineScreen}>
            <div className={`glass ${styles.offlineCard}`}>
                <div className={styles.statusIcon}>
                    <RefreshCw size={64} className={`${loading ? 'animate-spin' : ''} ${styles.statusGlyph}`} />
                </div>
                <h2 className={styles.title}>
                    {t('setup.errorUserTitle')}
                </h2>
                <p className={styles.description}>
                    {t('setup.errorUserDesc')}
                </p>
                <p className={styles.contactHint}>
                    {t('setup.errorContactAdmin')}
                </p>

                <div className={styles.actions}>
                    <button
                        onClick={onRetry}
                        disabled={loading}
                        className={`ui-primary-action ${styles.retryButton}`}
                    >
                        {!loading && <RefreshCw size={18} />}
                        {loading ? t('common.processing') : t('setup.retry')}
                    </button>

                    <div className={styles.errorDetail}>
                        {t('setup.errorApiDown')}: CORE_API_UNREACHABLE / 502_BAD_GATEWAY
                    </div>
                </div>
            </div>
        </div >
    );
};

export default BackendOffline;
