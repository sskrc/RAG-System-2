import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Folder, Check, X, ChevronUp, ChevronDown, Play, HardDrive, FileText } from 'lucide-react';
import type { Inode } from '../../../types';
import { isImageFile, isVideoFile, isAudioFile, formatSize } from '../../../utils/fileUtils';
import { Thumbnail } from './Thumbnail';
import { FileIcon } from './FileIcon';
import { useTranslation } from 'react-i18next';

export interface SortConfig {
    key: string;
    direction: 'asc' | 'desc';
}

interface FileListProps {
    files: Inode[];
    selectedFiles: Inode[];
    sortConfig: SortConfig;
    onSort: (key: string) => void;
    onFileClick: (e: React.MouseEvent, file: Inode) => void;
    onFileDoubleClick: (file: Inode) => void;

    // Create item props
    isCreatingFolder?: boolean;
    createItemKind?: 'folder' | 'file';
    newFolderName?: string;
    setNewFolderName?: (name: string) => void;
    newFolderInputRef?: React.RefObject<HTMLInputElement | null>;
    onConfirmCreateFolder?: () => void;
    onCancelCreateFolder?: () => void;
    onFileFocus?: (file: Inode) => void;

    onDropToFolder?: (inos: any[], targetFolder: Inode) => void;
    loading?: boolean;
    isMobile?: boolean;
    focusedFileId?: React.Key | null;
}

export const FileList: React.FC<FileListProps> = ({
    files, selectedFiles, sortConfig, onSort, onFileClick, onFileDoubleClick,
    isCreatingFolder, createItemKind = 'folder', newFolderName, setNewFolderName, newFolderInputRef, onConfirmCreateFolder, onCancelCreateFolder,
    onFileFocus,
    onDropToFolder,
    loading,
    isMobile,
    focusedFileId
}) => {
    const { t } = useTranslation();
    const [dragOverIno, setDragOverIno] = React.useState<number | null>(null);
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
        // If dragging an item that's not selected, we just drag that item.
        // If dragging an item that IS selected, we drag all selected items.
        const isSelected = selectedFiles.some(f => f.id === file.id);
        const inos = isSelected ? selectedFiles.map(f => f.id) : [file.id];

        e.dataTransfer.setData('application/json', JSON.stringify(inos));
        e.dataTransfer.effectAllowed = 'move';

        // Optional: set a drag image or ghost effect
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
        if (target.kind === 'Directory') {
            try {
                const data = e.dataTransfer.getData('application/json');
                if (data) {
                    const inos = JSON.parse(data) as any[];
                    // Filter out the target folder itself from the list of moved items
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
        <div className="ui-list-panel">
            {/* Header */}
            <div className="file-list-header glass ui-list-header" style={{
                display: 'grid',
                gridTemplateColumns: '14px 1fr 100px 100px 180px',
                padding: '12px 24px',
                borderBottom: '1px solid var(--border-color)',
                userSelect: 'none',
                background: 'rgba(0,0,0,0.2)'
            }}>
                <div style={{ visibility: 'hidden' }}>-</div>
                {['name', 'kind', 'size', 'mtime'].map((key) => (
                    <div
                        key={key}
                        onClick={() => onSort(key)}
                        style={{
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            color: sortConfig.key === key ? 'var(--accent-primary)' : 'inherit',
                            transition: 'color 0.2s'
                        }}
                    >
                        {key.charAt(0).toUpperCase() + key.slice(1)}
                        {sortConfig.key === key && (
                            sortConfig.direction === 'asc' ? <ChevronUp size={12} /> : <ChevronDown size={12} />
                        )}
                    </div>
                ))}
            </div>

            <div className="ui-list-scroll">
                <AnimatePresence mode="popLayout">
                    {isCreatingFolder && (
                        <motion.div
                            data-file-create-row="true"
                            initial={{ opacity: 0, y: -10 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -10 }}
                            className="file-list-row"
                            style={{
                                display: 'grid',
                                gridTemplateColumns: '1fr 100px 100px 180px',
                                padding: '10px 24px',
                                borderBottom: '1px solid rgba(255,255,255,0.02)',
                                background: 'rgba(255,255,255,0.02)'
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', gridColumn: '1 / -1' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                    {createItemKind === 'file' ? (
                                        <FileText size={18} style={{ color: 'var(--accent-primary)' }} />
                                    ) : (
                                        <Folder size={18} style={{ color: 'var(--accent-primary)' }} />
                                    )}
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                        <input
                                            ref={newFolderInputRef}
                                            type="text"
                                            value={newFolderName}
                                            onChange={(e) => setNewFolderName?.(e.target.value)}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') onConfirmCreateFolder?.();
                                                if (e.key === 'Escape') onCancelCreateFolder?.();
                                            }}
                                            style={{
                                                background: 'var(--surface-color)',
                                                border: '1px solid var(--accent-primary)',
                                                borderRadius: '4px',
                                                color: 'white',
                                                padding: '2px 8px',
                                                fontSize: '13px',
                                                outline: 'none'
                                            }}
                                        />
                                        <button onClick={() => onConfirmCreateFolder?.()} className="glass" style={{ padding: 4, borderRadius: 4, cursor: 'pointer', color: '#4ade80' }}>
                                            <Check size={14} />
                                        </button>
                                        <button onClick={() => onCancelCreateFolder?.()} className="glass" style={{ padding: 4, borderRadius: 4, cursor: 'pointer', color: '#f87171' }}>
                                            <X size={14} />
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </motion.div>
                    )}
                    {files.map((file) => {
                        const isFocused = focusedFileId === file.id;
                        return (
                            <motion.div
                                key={file.id}
                                data-file-id={file.id}
                                initial={{ opacity: 0, y: 5 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: -5 }}
                                whileHover={{ background: 'rgba(255,255,255,0.02)' }}
                                onClick={(e) => handleFileTap(e, file)}
                                className={`file-list-row ui-list-row ${selectedFiles.some(f => f.id === file.id) ? 'selected' : ''}`}
                                draggable={!isMobile}
                                onDragStart={(e: any) => handleDragStart(e, file)}
                                onDragOver={(e: any) => handleDragOver(e, file)}
                                onDragLeave={handleDragLeave}
                                onDrop={(e: any) => handleDrop(e, file)}
                                style={{
                                    display: 'grid',
                                    gridTemplateColumns: '1fr 100px 100px 180px',
                                    padding: '10px 24px',
                                    cursor: 'pointer',
                                    background: dragOverIno === file.id
                                        ? 'rgba(129, 140, 248, 0.15)'
                                        : (selectedFiles.some(f => f.id === file.id) ? 'rgba(129, 140, 248, 0.15)' : 'rgba(255, 255, 255, 0)'),
                                    outline: dragOverIno === file.id
                                        ? '2px dashed var(--accent-primary)'
                                        : (isFocused ? '2px solid rgba(255,255,255,0.35)' : 'none'),
                                    outlineOffset: '-2px',
                                    boxShadow: isFocused ? 'inset 0 0 0 1px rgba(255,255,255,0.16)' : 'none',
                                    borderLeft: selectedFiles.some(f => f.id === file.id) ? '4px solid var(--accent-primary)' : '4px solid transparent',
                                    overflow: 'hidden',
                                    userSelect: 'none',
                                    position: 'relative',
                                    transition: 'all 0.2s ease'
                                }}
                            >
                            <div className="file-list-cell-name" style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0, flex: 1 }}>
                                <div style={{ flexShrink: 0 }}>
                                    {(isImageFile(file.name) || isVideoFile(file.name) || isAudioFile(file.name)) && file.file_uuid ? (
                                        <div style={{
                                            width: '24px',
                                            height: '24px',
                                            borderRadius: '4px',
                                            overflow: 'hidden',
                                            position: 'relative',
                                            background: 'var(--surface-color)',
                                            border: '1px solid var(--border-color)',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center'
                                        }}>
                                            <Thumbnail file={file} size={24} />
                                            {isVideoFile(file.name) && (
                                                <div style={{
                                                    position: 'absolute',
                                                    inset: 0,
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    background: 'rgba(0,0,0,0.2)',
                                                    color: '#fff'
                                                }}>
                                                    <Play size={8} fill="currentColor" />
                                                </div>
                                            )}
                                        </div>
                                    ) : (
                                        <FileIcon file={file} size={18} />
                                    )}
                                </div>
                                <span className="ui-text-ellipsis" style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{file.name}</span>
                            </div>
                            <div className="file-list-cell-kind" style={{ color: 'var(--text-muted)', fontSize: '11px' }}>{file.kind}</div>
                            <div className="file-list-cell-size" style={{ color: 'var(--text-secondary)' }}>
                                {file.kind === 'Directory' && file.storage_mode !== 'Object' ? '--' : formatSize(file.size)}
                            </div>
                                <div className="file-list-cell-modified" style={{ color: 'var(--text-muted)', fontSize: '12px' }}>
                                    {new Date(file.mtime).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                                </div>
                            </motion.div>
                        );
                    })}
                    {files.length === 0 && !loading && (
                        <div style={{ padding: '60px', textAlign: 'center', color: 'var(--text-muted)' }}>
                            <div style={{ marginBottom: '12px', opacity: 0.3 }}><HardDrive size={48} style={{ margin: '0 auto' }} /></div>
                            {t('explorer.noFiles')}
                        </div>
                    )}
                </AnimatePresence>
            </div>
        </div>
    );
};

export default FileList;
