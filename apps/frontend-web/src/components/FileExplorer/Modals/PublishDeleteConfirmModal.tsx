import React from 'react';
import { createPortal } from 'react-dom';
import { Trash2 } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';

interface PublishDeleteConfirmModalProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => void;
    slug: string;
}

const PublishDeleteConfirmModal: React.FC<PublishDeleteConfirmModalProps> = ({ isOpen, onClose, onConfirm, slug }) => {
    const { t } = useTranslation();
    if (!isOpen) return null;

    const shortSlug = (slug || '').substring(0, 10).toUpperCase();

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <>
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
                            justifyContent: 'center'
                        }}
                    />
                    <motion.div
                        className="modal-content glass"
                        initial={{ opacity: 0, scale: 0.95, x: '-50%', y: '-40%' }}
                        animate={{ opacity: 1, scale: 1, x: '-50%', y: '-50%' }}
                        exit={{ opacity: 0, scale: 0.95, x: '-50%', y: '-40%' }}
                        style={{
                            position: 'fixed',
                            zIndex: 10000,
                            top: '50%',
                            left: '50%',
                            width: '400px',
                            maxWidth: '90vw',
                            padding: '24px',
                            borderRadius: '16px',
                            border: '1px solid var(--border-color)',
                            background: 'var(--panel-bg)',
                            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
                        }}
                    >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', alignItems: 'center', textAlign: 'center' }}>
                            <div style={{
                                width: '48px',
                                height: '48px',
                                borderRadius: '50%',
                                background: 'var(--danger-soft)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                color: 'var(--danger)'
                            }}>
                                <Trash2 size={24} />
                            </div>

                            <div>
                                <h3 style={{ fontSize: '18px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '8px' }}>
                                    {t('sidebar.deletePublish') || 'Delete Published Page'}
                                </h3>
                                <p style={{ fontSize: '14px', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                                    {t('sidebar.deletePublishConfirm', { slug: shortSlug }) || `Are you sure you want to delete the published page "${shortSlug}"?`}
                                    <br />
                                    {t('delete.warning')}
                                </p>
                            </div>

                            <div style={{ display: 'flex', gap: '12px', width: '100%', marginTop: '8px' }}>
                                <button
                                    onClick={onClose}
                                    className="ui-secondary-action"
                                    style={{ flex: 1, padding: '10px' }}
                                >
                                    {t('common.cancel')}
                                </button>
                                <button
                                    onClick={onConfirm}
                                    style={{
                                        flex: 1,
                                        padding: '10px',
                                        borderRadius: '8px',
                                        border: 'none',
                                        background: 'var(--danger-solid)',
                                        color: 'var(--on-solid)',
                                        cursor: 'pointer',
                                        fontSize: '14px',
                                        fontWeight: 500,
                                        transition: 'all 0.2s',
                                        boxShadow: '0 4px 12px rgba(239, 68, 68, 0.3)'
                                    }}
                                    onMouseEnter={(e) => e.currentTarget.style.background = 'var(--danger-solid)'}
                                    onMouseLeave={(e) => e.currentTarget.style.background = 'var(--danger-solid)'}
                                >
                                    {t('common.delete')}
                                </button>
                            </div>
                        </div>
                    </motion.div>
                </>
            )}
        </AnimatePresence>,
        document.body
    );
};

export default PublishDeleteConfirmModal;
