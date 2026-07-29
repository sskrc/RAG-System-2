import React from 'react';
import { motion } from 'framer-motion';
import { HardDrive, Play, Image as ImageIcon, Music, FolderPlus, Check, X, FileText } from 'lucide-react';
import type { Inode } from '../../../types';
import { isImageFile, isVideoFile, isAudioFile, formatSize } from '../../../utils/fileUtils';
import { Thumbnail } from './Thumbnail';
import { FileIcon } from './FileIcon';
import { useTranslation } from 'react-i18next';

interface FileGridProps {
    files: Inode[];
    selectedFiles: Inode[];
    loading: boolean;
    onFileClick: (e: React.MouseEvent, file: Inode) => void;
    onFileDoubleClick: (file: Inode) => void;
    onFileFocus?: (file: Inode) => void;
    onDropToFolder?: (inos: any[], targetFolder: Inode) => void;
    isMobile?: boolean;
    focusedFileId?: React.Key | null;
    isCreatingFolder?: boolean;
    createItemKind?: 'folder' | 'file';
    newFolderName?: string;
    setNewFolderName?: (name: string) => void;
    newFolderInputRef?: React.RefObject<HTMLInputElement | null>;
    onConfirmCreateFolder?: () => void;
    onCancelCreateFolder?: () => void;
}

export const FileGrid: React.FC<FileGridProps> = ({
    files,
    selectedFiles,
    loading,
    onFileClick,
    onFileDoubleClick,
    onFileFocus,
    onDropToFolder,
    isMobile,
    focusedFileId,
    isCreatingFolder,
    createItemKind = 'folder',
    newFolderName,
    setNewFolderName,
    newFolderInputRef,
    onConfirmCreateFolder,
    onCancelCreateFolder,
}) => {
    const { t } = useTranslation();
    const [dragOverIno, setDragOverIno] = React.useState<any | null>(null);
    const springLoadTimerRef = React.useRef<NodeJS.Timeout | null>(null);
    const lastTapRef = React.useRef<{ id: any, time: number } | null>(null);

    const handleFileTap = (e: React.MouseEvent, file: Inode) => {
        onFileFocus?.(file);
        onFileClick(e, file);
        const now = e.timeStamp;
        const lastTap = lastTapRef.current;
        const DOUBLE_TAP_DELAY = 300;

        if (lastTap && (now - lastTap.time) < DOUBLE_TAP_DELAY && lastTap.id === file.id) {
            // Double tap detected
            onFileDoubleClick(file);
            lastTapRef.current = null; // Reset
        } else {
            lastTapRef.current = { id: file.id, time: now };
        }
    };

    const handleDragStart = (e: React.DragEvent, file: Inode) => {
        const isSelected = selectedFiles.some(f => f.id === file.id);
        const inos = isSelected ? selectedFiles.map(f => f.id) : [file.id];

        e.dataTransfer.setData('application/json', JSON.stringify(inos));
        e.dataTransfer.effectAllowed = 'move';
    };

    const handleDragOver = (e: React.DragEvent, target: Inode) => {
        if (target.kind === 'Directory') {
            e.preventDefault();
            if (dragOverIno !== target.id) {
                setDragOverIno(target.id);

                // Spring-loading for folders
                if (springLoadTimerRef.current) clearTimeout(springLoadTimerRef.current);
                springLoadTimerRef.current = setTimeout(() => {
                    onFileDoubleClick(target);
                    setDragOverIno(null);
                }, 1000);
            }
        }
    };

    const handleDragLeave = () => {
        setDragOverIno(null);
        if (springLoadTimerRef.current) {
            clearTimeout(springLoadTimerRef.current);
            springLoadTimerRef.current = null;
        }
    };

    const handleDrop = (e: React.DragEvent, target: Inode) => {
        e.preventDefault();
        setDragOverIno(null);
        if (springLoadTimerRef.current) {
            clearTimeout(springLoadTimerRef.current);
            springLoadTimerRef.current = null;
        }
        if (target.kind === 'Directory' && onDropToFolder) {
            try {
                const data = e.dataTransfer.getData('application/json');
                if (data) {
                    const inos = JSON.parse(data) as any[];
                    const validInos = inos.filter(id => id !== target.id);
                    if (validInos.length > 0) {
                        onDropToFolder?.(validInos, target);
                    }
                }
            } catch (err) {
                console.error("Drop failed:", err);
            }
        }
    };
    return (
        <div className="file-grid file-grid-container">
            {isCreatingFolder && (
                <motion.div
                    key="new-folder"
                    data-file-create-row="true"
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    className="file-grid-card is-selected"
                >
                    <div className={`file-grid-preview ${createItemKind === 'file' ? 'is-file' : 'is-directory'}`}>
                        {createItemKind === 'file' ? <FileText size={40} /> : <FolderPlus size={40} />}
                    </div>
                    <div className="file-grid-info" style={{ gap: '8px' }}>
                        <input
                            ref={newFolderInputRef}
                            type="text"
                            value={newFolderName}
                            onChange={(e) => setNewFolderName?.(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') onConfirmCreateFolder?.();
                                if (e.key === 'Escape') onCancelCreateFolder?.();
                            }}
                            className="glass-input"
                            style={{
                                width: '100%',
                                borderRadius: '6px',
                                padding: '6px 8px',
                                fontSize: '12px',
                                textAlign: 'center'
                            }}
                        />
                        <div style={{ display: 'flex', justifyContent: 'center', gap: '6px' }}>
                            <button onClick={() => onConfirmCreateFolder?.()} className="glass" style={{ padding: 5, borderRadius: 5, cursor: 'pointer', color: '#4ade80' }}>
                                <Check size={14} />
                            </button>
                            <button onClick={() => onCancelCreateFolder?.()} className="glass" style={{ padding: 5, borderRadius: 5, cursor: 'pointer', color: '#f87171' }}>
                                <X size={14} />
                            </button>
                        </div>
                    </div>
                </motion.div>
            )}
            {files.map((file) => {
                const isSelected = selectedFiles.some(f => f.id === file.id);
                const isDragOver = dragOverIno === file.id;
                const isFocused = focusedFileId === file.id;
                const cardClassName = `file-grid-card${isSelected ? ' is-selected' : ''}${isDragOver ? ' is-dragover' : ''}`;
                const previewClassName = `file-grid-preview ${file.kind === 'Directory' ? 'is-directory' : 'is-file'}`;

                return (
                    <motion.div
                        key={file.id}
                        data-file-id={file.id}
                        initial={{ opacity: 0, scale: 0.9 }}
                        animate={{ opacity: 1, scale: 1 }}
                        whileHover={{ y: -4, background: 'rgba(255,255,255,0.04)' }}
                        onClick={(e) => handleFileTap(e, file)}
                        draggable={!isMobile}
                        onDragStart={(e: any) => handleDragStart(e, file)}
                        onDragOver={(e: any) => handleDragOver(e, file)}
                        onDragLeave={handleDragLeave}
                        onDrop={(e: any) => handleDrop(e, file)}
                        className={cardClassName}
                        style={{
                            outline: isFocused ? '2px solid rgba(255,255,255,0.35)' : 'none',
                            outlineOffset: '2px',
                            boxShadow: isFocused ? 'inset 0 0 0 1px rgba(255,255,255,0.16)' : 'none'
                        }}
                    >
                        <div className={previewClassName}>
                            {(isImageFile(file.name) || isVideoFile(file.name) || isAudioFile(file.name)) && file.file_uuid ? (
                                <div className="file-grid-media">
                                    <Thumbnail file={file} />
                                    <div className="file-grid-media-badge">
                                        {isVideoFile(file.name) ? <Play size={12} fill="currentColor" /> : isAudioFile(file.name) ? <Music size={12} /> : <ImageIcon size={12} />}
                                    </div>
                                </div>
                            ) : (
                                <FileIcon file={file} size={40} />
                            )}
                        </div>
                        <div className="file-grid-info">
                            <div className="file-grid-name">
                                {file.name || '/'}
                            </div>
                            <div className="file-grid-size">
                                {file.kind === 'Directory' && file.storage_mode !== 'Object' ? '--' : formatSize(file.size)}
                            </div>
                        </div>
                    </motion.div>
                );
            })}
            {files.length === 0 && !loading && !isCreatingFolder && (
                <div className="file-grid-empty">
                    <div className="file-grid-empty-icon"><HardDrive size={48} className="file-grid-empty-icon-svg" /></div>
                    {t('explorer.noFiles')}
                </div>
            )}
        </div>
    );
};

export default FileGrid;
