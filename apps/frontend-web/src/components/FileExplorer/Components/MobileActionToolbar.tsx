import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Download, Info, X, Move, Share2, Edit2, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Inode } from '../../../types';
import styles from './MobileActionToolbar.module.css';

interface MobileActionToolbarProps {
    selectedFiles: Inode[];
    onDownload: (files: Inode[]) => void;
    /** Left out, no rename button (a share that cannot be written to). */
    onRename?: (file: Inode) => void;
    /** A page that cannot move, share or show details (a share's) leaves those out, and so does its toolbar. */
    onMove?: (files: Inode[]) => void;
    /** Left out, no delete button (a share that cannot be written to). */
    onDelete?: (files: Inode[]) => void;
    onShare?: (file: Inode) => void;
    allowSharing?: boolean;
    onInfo?: (file: Inode) => void;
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
                    className={styles.dock}
                >
                    <div
                        className={`ui-popup ${styles.actionBar}`}
                    >
                        {selectedFiles.length > 1 && (
                            <div className={styles.selectionCount}>
                                {selectedFiles.length}
                            </div>
                        )}

                        {onMove && (
                            <button
                                onClick={() => onMove(selectedFiles)}
                                className={styles.actionButton}
                                title={t('common.move') || 'Move'}
                            >
                                <Move size={18} />
                            </button>
                        )}

                        <button
                            onClick={() => onDownload(selectedFiles)}
                            className={styles.actionButton}
                            title={t('common.download')}
                        >
                            <Download size={18} />
                        </button>

                        {isSingle && onRename && (
                            <button
                                onClick={() => onRename(selectedFiles[0])}
                                className={styles.actionButton}
                                title={t('common.rename') || 'Rename'}
                            >
                                <Edit2 size={18} />
                            </button>
                        )}

                        {onDelete && (
                            <button
                                onClick={() => onDelete(selectedFiles)}
                                className={styles.deleteButton}
                                title={t('common.delete') || 'Delete'}
                            >
                                <Trash2 size={18} />
                            </button>
                        )}

                        {isSingle && onShare && allowSharing && (
                            <button
                                onClick={() => onShare(selectedFiles[0])}
                                className={styles.actionButton}
                                title={t('common.share') || 'Share'}
                            >
                                <Share2 size={18} />
                            </button>
                        )}

                        {isSingle && onInfo && (
                            <button
                                onClick={() => onInfo(selectedFiles[0])}
                                className={styles.infoButton}
                                title={t('sidebar.infoTitle') || 'Info'}
                            >
                                <Info size={18} />
                            </button>
                        )}

                        <div className={styles.closeSection}>
                            <button
                                onClick={onClose}
                                aria-label={t('explorer.clearSelection')}
                                title={t('explorer.clearSelection')}
                                className={styles.closeButton}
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
