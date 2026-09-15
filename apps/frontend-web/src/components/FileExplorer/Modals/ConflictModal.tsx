import React from 'react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';

interface ConflictModalProps {
    isOpen: boolean;
    onClose: () => void;
    onResolve: (action: 'overwrite' | 'skip' | 'cancel') => void;
    itemName: string;
}

const ConflictModal: React.FC<ConflictModalProps> = ({ isOpen, onClose, onResolve, itemName }) => {
    const { t } = useTranslation();

    return (
        <AnimatePresence>
            {isOpen && (
                <div style={{
                    position: 'fixed',
                    inset: 0,
                    zIndex: 'var(--z-overlay)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: 'var(--space-7)'
                }}>
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={() => {
                            onResolve('cancel');
                            onClose();
                        }}
                        style={{
                            position: 'absolute',
                            inset: 0,
                            background: 'rgba(0,0,0,0.6)',
                            backdropFilter: 'blur(4px)',
                        }}
                    />
                    <motion.div
                        initial={{ opacity: 0, scale: 0.95, y: 20 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 20 }}
                        onClick={(e) => e.stopPropagation()}
                        style={{
                            position: 'relative',
                            zIndex: 1,
                            width: '400px',
                            maxWidth: '100%',
                            padding: 'var(--space-8)',
                            borderRadius: 'var(--radius-4)',
                            border: '1px solid var(--border-color)',
                            background: 'var(--panel-bg)',
                            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 'var(--space-7)'
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-6)' }}>
                            <div style={{
                                width: '48px',
                                height: '48px',
                                borderRadius: 'var(--radius-3)',
                                background: 'rgba(249, 115, 22, 0.2)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: 'var(--text-6)'
                            }}>
                                ⚠️
                            </div>
                            <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)', margin: 0 }}>
                                {t('common.conflict.title')}
                            </h3>
                        </div>

                        <p style={{ color: 'var(--text-secondary)', margin: 0, lineHeight: 'var(--leading-normal)', fontSize: 'var(--text-4)' }}>
                            {t('common.conflict.message', { name: itemName })}
                        </p>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                            <button
                                className="ui-warning-solid"
                                onClick={() => onResolve('overwrite')}
                                style={{
                                    width: '100%',
                                    padding: 'var(--space-5)',
                                    borderRadius: 'var(--radius-2)',
                                    fontSize: 'var(--text-4)',
                                    fontWeight: 'var(--weight-semibold)',
                                    boxShadow: '0 4px 12px rgba(249, 115, 22, 0.2)'
                                }}
                            >
                                {t('common.conflict.overwrite')}
                            </button>
                            <button
                                className="ui-neutral-action"
                                onClick={() => onResolve('skip')}
                                style={{
                                    width: '100%',
                                    padding: 'var(--space-5)',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: 'var(--radius-2)',
                                    fontSize: 'var(--text-4)',
                                    fontWeight: 'var(--weight-semibold)',
                                }}
                            >
                                {t('common.conflict.skip', { defaultValue: 'Skip' })}
                            </button>
                            <button
                                className="ui-quiet-action"
                                onClick={() => {
                                    onResolve('cancel');
                                    onClose();
                                }}
                                style={{
                                    width: '100%',
                                    padding: 'var(--space-5)',
                                    background: 'none',
                                    border: 'none',
                                    borderRadius: 'var(--radius-2)',
                                    fontSize: 'var(--text-3)',
                                    fontWeight: 'var(--weight-medium)',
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
