import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Download, Info, X, Move, Share2, Edit2, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Inode } from '../../../types';

interface MobileActionToolbarProps {
    selectedFiles: Inode[];
    onDownload: (files: Inode[]) => void;
    onRename: (file: Inode) => void;
    onMove: (files: Inode[]) => void;
    onDelete: (files: Inode[]) => void;
    onShare: (file: Inode) => void;
    allowSharing?: boolean;
    onInfo: (file: Inode) => void;
    onClose: () => void;
}

const MobileActionToolbar: React.FC<MobileActionToolbarProps> = ({
    selectedFiles,
    onDownload,
    onRename,
    onMove,
    onDelete,
    onShare,
    allowSharing = true,
    onInfo,
    onClose
}) => {
    const { t } = useTranslation();
    const hasSelection = selectedFiles.length > 0;
    const isSingle = selectedFiles.length === 1;

    return (
        <AnimatePresence>
            {hasSelection && (
                <motion.div
                    initial={{ y: 100, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    exit={{ y: 100, opacity: 0 }}
                    style={{
                        position: 'fixed',
                        bottom: '24px',
                        left: 0,
                        right: 0,
                        margin: '0 auto',
                        maxWidth: '95%',
                        width: 'fit-content',
                        zIndex: 'var(--z-floating-toolbar)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                    }}
                >
                    <div
                        className="glass"
                        style={{
                            width: '100%',
                            background: 'rgba(30, 30, 46, 0.9)',
                            backdropFilter: 'blur(20px)',
                            border: '1px solid var(--border-strong)',
                            borderRadius: 'var(--radius-5)',
                            padding: 'var(--space-4) var(--space-6)',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 'var(--space-6)',
                            boxShadow: '0 20px 40px rgba(0, 0, 0, 0.5)'
                        }}
                    >
                        {selectedFiles.length > 1 && (
                            <div style={{
                                paddingRight: 'var(--space-5)',
                                borderRight: '1px solid var(--border-color)',
                                fontSize: 'var(--text-2)',
                                fontWeight: 'var(--weight-bold)',
                                color: 'var(--accent-primary)',
                                display: 'flex',
                                alignItems: 'center',
                                height: '24px'
                            }}>
                                {selectedFiles.length}
                            </div>
                        )}

                        <button
                            onClick={() => onMove(selectedFiles)}
                            style={{
                                background: 'transparent',
                                border: 'none',
                                color: 'var(--text-primary)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                padding: 'var(--space-3)',
                                cursor: 'pointer'
                            }}
                            title={t('common.move') || 'Move'}
                        >
                            <Move size={18} />
                        </button>

                        <button
                            onClick={() => onDownload(selectedFiles)}
                            style={{
                                background: 'transparent',
                                border: 'none',
                                color: 'var(--text-primary)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                padding: 'var(--space-3)',
                                cursor: 'pointer'
                            }}
                            title={t('common.download')}
                        >
                            <Download size={18} />
                        </button>

                        {isSingle && (
                            <button
                                onClick={() => onRename(selectedFiles[0])}
                                style={{
                                    background: 'transparent',
                                    border: 'none',
                                    color: 'var(--text-primary)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    padding: 'var(--space-3)',
                                    cursor: 'pointer'
                                }}
                                title={t('common.rename') || 'Rename'}
                            >
                                <Edit2 size={18} />
                            </button>
                        )}

                        <button
                            onClick={() => onDelete(selectedFiles)}
                            style={{
                                background: 'transparent',
                                border: 'none',
                                color: 'var(--danger)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                padding: 'var(--space-3)',
                                cursor: 'pointer'
                            }}
                            title={t('common.delete') || 'Delete'}
                        >
                            <Trash2 size={18} />
                        </button>

                        {isSingle && allowSharing && (
                            <button
                                onClick={() => onShare(selectedFiles[0])}
                                style={{
                                    background: 'transparent',
                                    border: 'none',
                                    color: 'var(--text-primary)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    padding: 'var(--space-3)',
                                    cursor: 'pointer'
                                }}
                                title={t('common.share') || 'Share'}
                            >
                                <Share2 size={18} />
                            </button>
                        )}

                        {isSingle && (
                            <button
                                onClick={() => onInfo(selectedFiles[0])}
                                style={{
                                    background: 'transparent',
                                    border: 'none',
                                    color: 'var(--accent-primary)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    padding: 'var(--space-3)',
                                    cursor: 'pointer'
                                }}
                                title={t('sidebar.infoTitle') || 'Info'}
                            >
                                <Info size={18} />
                            </button>
                        )}

                        <div style={{ marginLeft: 'var(--space-2)', paddingLeft: 'var(--space-5)', borderLeft: '1px solid var(--border-color)', height: '24px', display: 'flex', alignItems: 'center' }}>
                            <button
                                onClick={onClose}
                                style={{
                                    background: 'var(--surface-hover)',
                                    border: 'none',
                                    color: 'var(--text-muted)',
                                    padding: 'var(--space-3)',
                                    borderRadius: '50%',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center'
                                }}
                            >
                                <X size={14} />
                            </button>
                        </div>
                    </div>
                </motion.div>
            )}
        </AnimatePresence>
    );
};

export default MobileActionToolbar;
