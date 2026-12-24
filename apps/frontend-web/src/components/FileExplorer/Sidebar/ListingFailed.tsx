import React from 'react';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import styles from './ListingFailed.module.css';

/** In place of a file's links or pages when they could not be read, which is not the same as having none. */
const ListingFailed: React.FC<{ loading: boolean; onRetry: () => void }> = ({ loading, onRetry }) => {
    const { t } = useTranslation();
    return (
        <div role="alert" className={styles.failed}>
            <span>{t('sidebar.listingFailed')}</span>
            <button type="button" className="ui-secondary-action" disabled={loading} onClick={onRetry}>
                <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> {t('sidebar.listingRetry')}
            </button>
        </div>
    );
};

export default ListingFailed;
