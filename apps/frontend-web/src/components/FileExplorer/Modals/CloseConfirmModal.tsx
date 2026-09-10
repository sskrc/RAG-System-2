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
}

const CloseConfirmModal: React.FC<CloseConfirmModalProps> = ({ isOpen, onClose, onDiscard, onSaveAndClose }) => {
    const { t } = useTranslation();
    if (!isOpen) return null;

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    className="modal-backdrop"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    onClick={onClose}
                    style={{
                        position: 'fixed',
                        inset: 0,
                        zIndex: 9999,
                        background: 'rgba(0,0,0,0.6)',
                        backdropFilter: 'blur(4px)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '20px'
                    }}
                >
                    <motion.div
                        className="modal-content glass"
                        initial={{ opacity: 0, scale: 0.95, y: 20 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 20 }}
                        onClick={(e) => e.stopPropagation()}
                        style={{
                            width: '420px',
                            maxWidth: '100%',
                            padding: '32px',
                            borderRadius: '20px',
                            border: '1px solid var(--border-color)',
                            background: 'var(--bg-elevated)',
                            boxShadow: 'var(--shadow-lg)',
                            color: 'var(--text-primary)'
                        }}
                    >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', alignItems: 'center', textAlign: 'center' }}>
                            <div style={{
                                width: '56px',
                                height: '56px',
                                borderRadius: '16px',
                                background: 'var(--accent-soft)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                color: 'var(--accent-primary)',
                                marginBottom: '8px'
                            }}>
                                <Save size={28} style={{ margin: 'auto' }} />
                            </div>

                            <div>
                                <h3 style={{ fontSize: '20px', fontWeight: 600, marginBottom: '12px' }}>
                                    {t('preview.unsavedChangesTitle') || 'Unsaved Changes'}
                                </h3>
                                <p style={{ fontSize: '15px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                                    {t('preview.unsavedChangesMessage') || 'You have unsaved changes. Would you like to save them before closing?'}
                                </p>
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', width: '100%', marginTop: '8px' }}>
                                <button
                                    onClick={onSaveAndClose}
                                    style={{
                                        width: '100%',
                                        padding: '12px',
                                        borderRadius: '12px',
                                        border: 'none',
                                        background: 'var(--accent-primary)',
                                        color: 'var(--on-solid)',
                                        cursor: 'pointer',
                                        fontSize: '15px',
                                        fontWeight: 600,
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: '8px',
                                        boxShadow: '0 4px 12px rgba(99, 102, 241, 0.3)',
                                        transition: 'all 0.2s'
                                    }}
                                    onMouseEnter={(e) => e.currentTarget.style.filter = 'brightness(1.1)'}
                                    onMouseLeave={(e) => e.currentTarget.style.filter = 'none'}
                                >
                                    <Save size={18} />
                                    {t('preview.saveAndClose') || 'Save and Close'}
                                </button>

                                <div style={{ display: 'flex', gap: '10px', width: '100%' }}>
                                    <button
                                        onClick={onDiscard}
                                        style={{
                                            flex: 1,
                                            padding: '12px',
                                            borderRadius: '12px',
                                            border: '1px solid var(--danger-border)',
                                            background: 'var(--danger-soft)',
                                            color: 'var(--danger)',
                                            cursor: 'pointer',
                                            fontSize: '14px',
                                            fontWeight: 500,
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: '8px',
                                            transition: 'all 0.2s'
                                        }}
                                        onMouseEnter={(e) => e.currentTarget.style.background = 'var(--danger-soft)'}
                                        onMouseLeave={(e) => e.currentTarget.style.background = 'var(--danger-soft)'}
                                    >
                                        <LogOut size={16} />
                                        {t('preview.discardAndClose') || 'Discard Changes'}
                                    </button>

                                    <button
                                        onClick={onClose}
                                        style={{
                                            flex: 1,
                                            padding: '12px',
                                            borderRadius: '12px',
                                            border: '1px solid var(--border-color)',
                                            background: 'var(--surface-hover)',
                                            color: 'var(--text-primary)',
                                            cursor: 'pointer',
                                            fontSize: '14px',
                                            fontWeight: 500,
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: '8px',
                                            transition: 'all 0.2s'
                                        }}
                                        onMouseEnter={(e) => e.currentTarget.style.background = 'var(--surface-active)'}
                                        onMouseLeave={(e) => e.currentTarget.style.background = 'var(--surface-hover)'}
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
