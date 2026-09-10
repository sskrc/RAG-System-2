import React from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Share2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import ShareSection from '../Sidebar/ShareSection';
import { useViewportMetrics } from '../../../hooks/useViewportMetrics';
import type { Inode } from '../../../types';

interface ShareModalProps {
    isOpen: boolean;
    onClose: () => void;
    file: Inode | null;
}

const ShareModal: React.FC<ShareModalProps> = ({ isOpen, onClose, file }) => {
    const { t } = useTranslation();
    const viewport = useViewportMetrics();

    if (!isOpen || !file) return null;

    const overlayPadding = viewport.width < 768 ? 12 : 16;
    const maxContentHeight = viewport.height > 0
        ? `${Math.max(0, viewport.height - (overlayPadding * 2))}px`
        : 'calc(var(--app-viewport-height) - 32px)';

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <div style={{
                    position: 'fixed',
                    top: viewport.offsetTop,
                    left: viewport.offsetLeft,
                    width: viewport.width,
                    height: viewport.height,
                    zIndex: 9999,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: `${overlayPadding}px`,
                    boxSizing: 'border-box',
                    overflow: 'hidden',
                }}>
                    <motion.div
                        className="modal-backdrop"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={onClose}
                        style={{
                            position: 'absolute',
                            inset: 0,
                            background: 'rgba(0,0,0,0.6)',
                            backdropFilter: 'blur(4px)',
                        }}
                    />
                    <motion.div
                        className="modal-content glass"
                        initial={{ opacity: 0, scale: 0.95, y: 20 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 20 }}
                        onClick={(e) => e.stopPropagation()}
                        style={{
                            position: 'relative',
                            zIndex: 1,
                            width: '450px',
                            maxWidth: '100%',
                            maxHeight: maxContentHeight,
                            boxSizing: 'border-box',
                            padding: '24px',
                            borderRadius: '16px',
                            border: '1px solid var(--border-color)',
                            background: 'var(--panel-bg)',
                            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '20px',
                            overflow: 'hidden',
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                <div style={{
                                    width: '40px',
                                    height: '40px',
                                    borderRadius: '10px',
                                    background: 'var(--accent-soft)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    color: 'var(--accent-primary)'
                                }}>
                                    <Share2 size={20} />
                                </div>
                                <h3 style={{ fontSize: '18px', fontWeight: 600, color: 'var(--text-primary)' }}>
                                    {t('explorer.shareFile') || 'Share File'}
                                </h3>
                            </div>
                            <button
                                onClick={onClose}
                                style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '4px' }}
                                onMouseEnter={(e) => e.currentTarget.style.color = 'var(--text-primary)'}
                                onMouseLeave={(e) => e.currentTarget.style.color = 'var(--text-muted)'}
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <div
                            style={{
                                flex: 1,
                                minHeight: 0,
                                overflowY: 'auto',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '16px',
                                paddingRight: 2,
                                WebkitOverflowScrolling: 'touch',
                            }}
                        >
                            <div style={{ marginBottom: '8px' }}>
                                <p style={{ fontSize: '14px', color: 'var(--text-muted)', marginBottom: '4px' }}>
                                    {t('explorer.sharingLinkFor') || 'Sharing link for:'}
                                </p>
                                <p style={{ fontSize: '15px', fontWeight: 500, color: 'var(--text-primary)', wordBreak: 'break-all' }}>
                                    {file.name}
                                </p>
                            </div>

                            <ShareSection file={file} initialShowCreateForm={true} isModal={true} />
                        </div>

                    </motion.div>
                </div>
            )}
        </AnimatePresence>,
        document.body
    );
};

export default ShareModal;
