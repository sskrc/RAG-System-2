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
                    zIndex: 10000,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '20px'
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
                            padding: '24px',
                            borderRadius: '16px',
                            border: '1px solid var(--border-color)',
                            background: 'var(--panel-bg)',
                            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '20px'
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                            <div style={{
                                width: '48px',
                                height: '48px',
                                borderRadius: '12px',
                                background: 'rgba(249, 115, 22, 0.2)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: '24px'
                            }}>
                                ⚠️
                            </div>
                            <h3 style={{ fontSize: '20px', fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>
                                {t('common.conflict.title')}
                            </h3>
                        </div>

                        <p style={{ color: 'var(--text-secondary)', margin: 0, lineHeight: 1.6, fontSize: '15px' }}>
                            {t('common.conflict.message', { name: itemName })}
                        </p>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                            <button
                                onClick={() => onResolve('overwrite')}
                                style={{
                                    width: '100%',
                                    padding: '12px',
                                    background: 'var(--warning-solid)',
                                    color: 'var(--on-solid)',
                                    border: 'none',
                                    borderRadius: '10px',
                                    fontSize: '15px',
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                    transition: 'all 0.2s',
                                    boxShadow: '0 4px 12px rgba(249, 115, 22, 0.2)'
                                }}
                                onMouseEnter={(e) => e.currentTarget.style.background = '#ea580c'}
                                onMouseLeave={(e) => e.currentTarget.style.background = '#f97316'}
                            >
                                {t('common.conflict.overwrite')}
                            </button>
                            <button
                                onClick={() => onResolve('skip')}
                                style={{
                                    width: '100%',
                                    padding: '12px',
                                    background: 'var(--surface-hover)',
                                    color: 'var(--text-primary)',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: '10px',
                                    fontSize: '15px',
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                    transition: 'all 0.2s'
                                }}
                                onMouseEnter={(e) => e.currentTarget.style.background = 'var(--surface-active)'}
                                onMouseLeave={(e) => e.currentTarget.style.background = 'var(--surface-hover)'}
                            >
                                {t('common.conflict.skip', { defaultValue: 'Skip' })}
                            </button>
                            <button
                                onClick={() => {
                                    onResolve('cancel');
                                    onClose();
                                }}
                                style={{
                                    width: '100%',
                                    padding: '12px',
                                    background: 'none',
                                    color: 'var(--text-secondary)',
                                    border: 'none',
                                    borderRadius: '10px',
                                    fontSize: '14px',
                                    fontWeight: 500,
                                    cursor: 'pointer',
                                    transition: 'all 0.2s'
                                }}
                                onMouseEnter={(e) => e.currentTarget.style.color = 'var(--text-primary)'}
                                onMouseLeave={(e) => e.currentTarget.style.color = 'var(--text-secondary)'}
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
