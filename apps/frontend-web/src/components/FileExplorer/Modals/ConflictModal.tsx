import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import type { ConflictResolution } from '../../../contexts/FileUploadContext';
import styles from './ConflictModal.module.css';
import { useModalLayer } from '../../../hooks/useModalLayer';

interface ConflictModalProps {
    isOpen: boolean;
    onClose?: () => void;
    onResolve: (action: ConflictResolution) => void;
    itemName: string;
    /**
     * How many files wait behind this one. With some, leaving this file out
     * and stopping the rest are two answers; with none there is one.
     */
    remaining?: number;
}

const ConflictModal: React.FC<ConflictModalProps> = ({ isOpen, onClose, onResolve, itemName, remaining = 0 }) => {
    const { t } = useTranslation();
    // Escape and the backdrop are the last button: they never overwrite, and
    // never send the files that wait.
    const cancel = () => {
        onResolve('cancel');
        onClose?.();
    };
    const modalLayerRef = useModalLayer('all', { onEscape: cancel });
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
                        onClick={cancel}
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
                            {remaining > 0 && <> {t('common.conflict.remaining', { count: remaining })}</>}
                        </p>

                        <div className={styles.actions}>
                            <button
                                className={`ui-warning-solid ${styles.overwriteButton}`}
                                onClick={() => onResolve('overwrite')}
                            >
                                {t('common.conflict.overwrite')}
                            </button>
                            {remaining > 0 && (
                                <button
                                    className={`ui-neutral-action ${styles.skipButton}`}
                                    onClick={() => onResolve('skip')}
                                >
                                    {t('common.conflict.skip')}
                                </button>
                            )}
                            <button
                                className={`ui-quiet-action ${styles.cancelButton}`}
                                onClick={cancel}
                            >
                                {t(remaining > 0 ? 'common.conflict.cancelRest' : 'common.conflict.cancel')}
                            </button>
                        </div>
                    </motion.div>
                </div>
            )}
        </AnimatePresence>
    );
};

export default ConflictModal;
