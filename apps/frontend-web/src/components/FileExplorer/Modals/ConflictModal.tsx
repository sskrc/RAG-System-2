import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import styles from './ConflictModal.module.css';
import { useModalLayer } from '../../../hooks/useModalLayer';

interface ConflictModalProps {
    isOpen: boolean;
    onClose: () => void;
    onResolve: (action: 'overwrite' | 'skip' | 'cancel') => void;
    itemName: string;
}

const ConflictModal: React.FC<ConflictModalProps> = ({ isOpen, onClose, onResolve, itemName }) => {
    const { t } = useTranslation();
    const modalLayerRef = useModalLayer();
    const titleId = useId();

    return (
        <AnimatePresence>
            {isOpen && (
                <div className={styles.overlay}>
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="modal-backdrop modal-backdrop--nested"
                        onClick={() => {
                            onResolve('cancel');
                            onClose();
                        }}
                    />
                    <motion.div
                        initial={{ opacity: 0, scale: 0.95, y: 20 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 20 }}
                        ref={modalLayerRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby={titleId}
                        className={`modal-content modal-content--nested ${styles.dialog}`}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className={styles.header}>
                            <div className={styles.warningIcon}>
                                ⚠️
                            </div>
                            <h3 id={titleId} className={styles.title}>
                                {t('common.conflict.title')}
                            </h3>
                        </div>

                        <p className={styles.message}>
                            {t('common.conflict.message', { name: itemName })}
                        </p>

                        <div className={styles.actions}>
                            <button
                                className={`ui-warning-solid ${styles.overwriteButton}`}
                                onClick={() => onResolve('overwrite')}
                            >
                                {t('common.conflict.overwrite')}
                            </button>
                            <button
                                className={`ui-neutral-action ${styles.skipButton}`}
                                onClick={() => onResolve('skip')}
                            >
                                {t('common.conflict.skip')}
                            </button>
                            <button
                                className={`ui-quiet-action ${styles.cancelButton}`}
                                onClick={() => {
                                    onResolve('cancel');
                                    onClose();
                                }}
                            >
                                {t('common.conflict.cancel')}
                            </button>
                        </div>
                    </motion.div>
                </div>
            )}
        </AnimatePresence>
    );
};

export default ConflictModal;
