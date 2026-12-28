import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import NestedModalShell from '../../common/NestedModalShell';
import type { LeftOut } from '../../../hooks/useFileOperations';
import type { SkipReason } from '../../../types/api.generated';
import styles from './LeftOutModal.module.css';

/** A row per item up to here; the rest are counted. */
const SHOWN = 100;

const REASON: Record<SkipReason, string> = {
    name_taken: 'leftOut.reason.nameTaken',
    denied: 'leftOut.reason.denied',
    into_itself: 'leftOut.reason.intoItself',
    other: 'leftOut.reason.other',
};

interface LeftOutModalProps {
    left: LeftOut;
    onClose: () => void;
}

/** The items a move or copy left where they were, and why (feature-gaps-2026-12-28.md 18). */
const LeftOutModal: React.FC<LeftOutModalProps> = ({ left, onClose }) => {
    const { t } = useTranslation();
    const { action, total, items } = left;
    const counts = { total, left: items.length };
    return (
        <NestedModalShell
            isOpen
            onClose={onClose}
            icon={<AlertTriangle size={20} />}
            title={action === 'move' ? t('leftOut.move', counts) : t('leftOut.copy', counts)}
        >
            <ul className={styles.list}>
                {items.slice(0, SHOWN).map((item) => (
                    <li key={item.ino} className={styles.row}>
                        <span className={styles.name}>{item.name ?? t('leftOut.unnamed')}</span>
                        <span className={styles.reason}>{t(REASON[item.reason])}</span>
                    </li>
                ))}
            </ul>
            {items.length > SHOWN && <p className={styles.more}>{t('sidebar.andMore', { count: items.length - SHOWN })}</p>}
            <div className={styles.actions}>
                <button type="button" className="ui-primary-action" onClick={onClose}>{t('common.close')}</button>
            </div>
        </NestedModalShell>
    );
};

export default LeftOutModal;
