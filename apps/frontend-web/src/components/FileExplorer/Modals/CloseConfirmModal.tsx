import React, { useId } from 'react';
import { createPortal } from 'react-dom';
import { Save, LogOut, X } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import styles from './CloseConfirmModal.module.css';
import { useModalLayer } from '@rag-system/ui-kit/hooks/useModalLayer';

interface CloseConfirmModalProps {
    isOpen: boolean;
    onClose: () => void;
    onDiscard: () => void;
    /** Null when nothing on screen can save: then the dialog only discards or stays. */
    onSaveAndClose: (() => void) | null;
    /** A save is running: every button waits for it (PA-40). */
    saving?: boolean;
    /** The last save failed; the preview stayed open. */
    saveFailed?: boolean;
}

const CloseConfirmModal: React.FC<CloseConfirmModalProps> = ({ isOpen, onClose, onDiscard, onSaveAndClose, saving = false, saveFailed = false }) => {
    const { t } = useTranslation();
    // Escape stays while a save decides whether the preview closes (PA-40).
    const modalLayerRef = useModalLayer('all', { onEscape: () => { if (!saving) onClose(); } });
    const titleId = useId();
    if (!isOpen) return null;

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    className={`modal-backdrop modal-backdrop--center ${styles.backdrop}`}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    onClick={saving ? undefined : onClose}
                >
                    <motion.div
                        ref={modalLayerRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby={titleId}
                        className={`modal-content ${styles.dialog}`}
                        initial={{ opacity: 0, scale: 0.95, y: 20 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 20 }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className={styles.dialogBody}>
                            <div className={styles.iconBadge}>
                                <Save size={28} className={styles.saveIcon} />
                            </div>

                            <div>
                                <h3 id={titleId} className={styles.title}>
                                    {t('preview.unsavedChangesTitle') || 'Unsaved Changes'}
                                </h3>
                                <p className={styles.message}>
                                    {t('preview.unsavedChangesMessage') || 'You have unsaved changes. Would you like to save them before closing?'}
                                </p>
                                {saveFailed && (
                                    <p role="alert" className={styles.saveError}>
                                        {t('preview.saveAndCloseFailed')}
                                    </p>
                                )}
                            </div>

                            <div className={styles.actions}>
                                {onSaveAndClose && (
                                    <button
                                        className={`ui-brighten-hover ${styles.saveAndCloseButton}`}
                                        onClick={onSaveAndClose}
                                        disabled={saving}
                                    >
                                        <Save size={18} />
                                        {saving ? t('preview.saving') : (t('preview.saveAndClose') || 'Save and Close')}
                                    </button>
                                )}

                                <div className={styles.secondaryActions}>
                                    <button
                                        className={`ui-danger-soft ${styles.discardButton}`}
                                        onClick={onDiscard}
                                        disabled={saving}
                                    >
                                        <LogOut size={16} />
                                        {t('preview.discardAndClose') || 'Discard Changes'}
                                    </button>

                                    <button
                                        className={`ui-neutral-action ${styles.cancelButton}`}
                                        onClick={onClose}
                                        disabled={saving}
                                    >
                                        <X size={16} />
                                        {t('common.cancel') || 'Cancel'}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>,
        document.body
    );
};

export default CloseConfirmModal;
