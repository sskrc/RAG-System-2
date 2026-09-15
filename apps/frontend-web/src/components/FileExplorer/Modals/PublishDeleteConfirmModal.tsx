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
                        className="modal-backdrop modal-backdrop--center"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={onClose}
                    />
                    <motion.div
                        className="modal-content modal-content--fixed"
                        initial={{ opacity: 0, scale: 0.95, x: '-50%', y: '-40%' }}
                        animate={{ opacity: 1, scale: 1, x: '-50%', y: '-50%' }}
                        exit={{ opacity: 0, scale: 0.95, x: '-50%', y: '-40%' }}
                        style={{ width: '400px' }}
                    >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)', alignItems: 'center', textAlign: 'center' }}>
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
                                <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)', marginBottom: 'var(--space-4)' }}>
                                    {t('sidebar.deletePublish') || 'Delete Published Page'}
                                </h3>
                                <p style={{ fontSize: 'var(--text-3)', color: 'var(--text-secondary)', lineHeight: 'var(--leading-normal)' }}>
                                    {t('sidebar.deletePublishConfirm', { slug: shortSlug }) || `Are you sure you want to delete the published page "${shortSlug}"?`}
                                    <br />
                                    {t('delete.warning')}
                                </p>
                            </div>

                            <div style={{ display: 'flex', gap: 'var(--space-5)', width: '100%', marginTop: 'var(--space-4)' }}>
                                <button
                                    onClick={onClose}
                                    className="ui-secondary-action"
                                    style={{ flex: 1, padding: 'var(--space-4)' }}
                                >
                                    {t('common.cancel')}
                                </button>
                                <button
                                    onClick={onConfirm}
                                    className="ui-danger-solid"
                                    style={{
                                        flex: 1,
                                        padding: 'var(--space-4)',
                                        borderRadius: 'var(--radius-2)',
                                        fontSize: 'var(--text-3)',
                                        fontWeight: 'var(--weight-medium)',
                                        boxShadow: '0 4px 12px rgba(239, 68, 68, 0.3)'
                                    }}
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
