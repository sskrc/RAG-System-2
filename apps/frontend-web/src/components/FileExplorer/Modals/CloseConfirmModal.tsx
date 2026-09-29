import React from 'react';
import { createPortal } from 'react-dom';
import { Save, LogOut, X } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';

interface CloseConfirmModalProps {
    isOpen: boolean;
    onClose: () => void;
    onDiscard: () => void;
    onSaveAndClose: () => void;
    /** A save is running: every button waits for it (PA-40). */
    saving?: boolean;
    /** The last save failed; the preview stayed open. */
    saveFailed?: boolean;
}

const CloseConfirmModal: React.FC<CloseConfirmModalProps> = ({ isOpen, onClose, onDiscard, onSaveAndClose, saving = false, saveFailed = false }) => {
    const { t } = useTranslation();
    if (!isOpen) return null;

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    className="modal-backdrop modal-backdrop--center"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    onClick={saving ? undefined : onClose}
                    style={{ padding: 'var(--space-7)' }}
                >
                    <motion.div
                        className="modal-content"
                        initial={{ opacity: 0, scale: 0.95, y: 20 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 20 }}
                        onClick={(e) => e.stopPropagation()}
                        style={{ width: '420px' }}
                    >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-7)', alignItems: 'center', textAlign: 'center' }}>
                            <div style={{
                                width: '56px',
                                height: '56px',
                                borderRadius: 'var(--radius-4)',
                                background: 'var(--accent-soft)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                color: 'var(--accent-primary)',
                                marginBottom: 'var(--space-4)'
                            }}>
                                <Save size={28} style={{ margin: 'auto' }} />
                            </div>

                            <div>
                                <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-5)' }}>
                                    {t('preview.unsavedChangesTitle') || 'Unsaved Changes'}
                                </h3>
                                <p style={{ fontSize: 'var(--text-4)', color: 'var(--text-secondary)', lineHeight: 'var(--leading-normal)' }}>
                                    {t('preview.unsavedChangesMessage') || 'You have unsaved changes. Would you like to save them before closing?'}
                                </p>
                                {saveFailed && (
                                    <p role="alert" style={{ fontSize: 'var(--text-3)', color: 'var(--danger)', marginTop: 'var(--space-4)' }}>
                                        {t('preview.saveAndCloseFailed')}
                                    </p>
                                )}
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', width: '100%', marginTop: 'var(--space-4)' }}>
                                <button
                                    className="ui-brighten-hover"
                                    onClick={onSaveAndClose}
                                    disabled={saving}
                                    style={{
                                        width: '100%',
                                        padding: 'var(--space-5)',
                                        borderRadius: 'var(--radius-3)',
                                        border: 'none',
                                        background: 'var(--accent-primary)',
                                        color: 'var(--on-solid)',
                                        cursor: 'pointer',
                                        fontSize: 'var(--text-4)',
                                        fontWeight: 'var(--weight-semibold)',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: 'var(--space-4)',
                                        boxShadow: '0 4px 12px var(--accent-border)',
                                        transition: 'all var(--duration-base)'
                                    }}
                                >
                                    <Save size={18} />
                                    {saving ? t('preview.saving') : (t('preview.saveAndClose') || 'Save and Close')}
                                </button>

                                <div style={{ display: 'flex', gap: 'var(--space-4)', width: '100%' }}>
                                    <button
                                        className="ui-danger-soft"
                                        onClick={onDiscard}
                                        disabled={saving}
                                        style={{ flex: 1, padding: 'var(--space-5)', borderRadius: 'var(--radius-3)', border: '1px solid var(--danger-border)', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-4)', transition: 'all var(--duration-base)' }}
                                    >
                                        <LogOut size={16} />
                                        {t('preview.discardAndClose') || 'Discard Changes'}
                                    </button>

                                    <button
                                        className="ui-neutral-action"
                                        onClick={onClose}
                                        disabled={saving}
                                        style={{ flex: 1, padding: 'var(--space-5)', borderRadius: 'var(--radius-3)', border: '1px solid var(--border-color)', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-4)', transition: 'all var(--duration-base)' }}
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
