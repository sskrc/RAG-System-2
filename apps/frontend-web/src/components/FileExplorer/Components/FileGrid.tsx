import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { HardDrive, Play, Image as ImageIcon, Music, FolderPlus, Check, X, FileText } from 'lucide-react';
import type { Inode } from '../../../types';
import { isImageFile, isVideoFile, isAudioFile, isExecutableIconFile, formatSize } from '../../../utils/fileUtils';
import { Thumbnail } from './Thumbnail';
import { FileIcon } from './FileIcon';
import { useTranslation } from 'react-i18next';
import { useEventCallback } from '../../../hooks/useEventCallback';
import { useRowMetrics } from '../utils/useRowWindow';
import { WINDOWING_MIN_ITEMS, computeWindow } from '../utils/windowing';

interface FileGridCardProps {
    file: Inode;
    isSelected: boolean;
    isDragOver: boolean;
    isFocused: boolean;
    selectionActive?: boolean;
    isMobile?: boolean;
    onTap: (e: React.MouseEvent, file: Inode) => void;
    onContextMenu: (e: React.MouseEvent, file: Inode) => void;
    onDragStart: (e: React.DragEvent, file: Inode) => void;
    onDragOver: (e: React.DragEvent, file: Inode) => void;
    onDragLeave: () => void;
    onDrop: (e: React.DragEvent, file: Inode) => void;
}

/**
 * One tile.
 *
 * Memoized so that moving any of FileExplorer's ~50 state values only
 * re-renders the tiles whose own flags actually changed. This only holds while
 * every callback prop keeps a stable identity — hence useEventCallback in the
 * parent rather than inline arrows.
 */
const FileGridCard = React.memo<FileGridCardProps>(({
    file,
    isSelected,
    isDragOver,
    isFocused,
    selectionActive,
    isMobile,
    onTap,
    onContextMenu,
    onDragStart,
    onDragOver,
    onDragLeave,
    onDrop,
}) => {
    const cardClassName = `file-grid-card${isSelected ? ' is-selected' : ''}${isDragOver ? ' is-dragover' : ''}`;
    const previewClassName = `file-grid-preview ${file.kind === 'Directory' ? 'is-directory' : 'is-file'}`;

    return (
        <motion.div
            data-file-id={file.id}
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            whileHover={{ y: -4, background: 'var(--surface-hover)' }}
            onClick={(e) => onTap(e, file)}
            onContextMenu={(e) => onContextMenu(e, file)}
            draggable={!isMobile}
            onDragStart={(e: any) => onDragStart(e, file)}
            onDragOver={(e: any) => onDragOver(e, file)}
            onDragLeave={onDragLeave}
            onDrop={(e: any) => onDrop(e, file)}
            className={cardClassName}
            style={{
                position: 'relative',
                outline: isFocused ? '2px solid var(--border-strong)' : 'none',
                outlineOffset: '2px',
                boxShadow: isFocused ? 'inset 0 0 0 1px var(--focus-ring)' : 'none'
            }}
        >
            <AnimatePresence initial={false}>
                {selectionActive && (
                    <motion.div
                        data-file-check
                        initial={{ opacity: 0, scale: 0.4 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.4 }}
                        transition={{ duration: 0.15, ease: 'easeOut' }}
                        style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            zIndex: 2,
                            // Generous hit area for tap-toggle and sweep starts.
                            padding: 'var(--space-5)',
                            display: 'flex'
                        }}
                    >
                        <div
                            style={{
                                width: '22px',
                                height: '22px',
                                borderRadius: '50%',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                background: isSelected ? 'var(--accent-primary)' : 'rgba(20, 20, 32, 0.65)',
                                border: isSelected ? '2px solid var(--accent-primary)' : '2px solid var(--border-strong)',
                                color: 'var(--text-on-accent)',
                                transition: 'all var(--duration-fast) var(--ease-standard)'
                            }}
                        >
                            {isSelected && <Check size={14} strokeWidth={3} />}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
            <div className={previewClassName}>
                {(isImageFile(file.name) || isVideoFile(file.name) || isAudioFile(file.name)) && file.file_uuid ? (
                    <div className="file-grid-media">
                        <Thumbnail file={file} />
                        <div className="file-grid-media-badge">
                            {isVideoFile(file.name) ? <Play size={12} fill="currentColor" /> : isAudioFile(file.name) ? <Music size={12} /> : <ImageIcon size={12} />}
                        </div>
                    </div>
                ) : isExecutableIconFile(file.name) && file.file_uuid ? (
                    <div className="file-grid-media file-grid-media--icon">
                        <Thumbnail file={file} />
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
});
FileGridCard.displayName = 'FileGridCard';

interface FileGridProps {
    files: Inode[];
    selectedFiles: Inode[];
    loading: boolean;
    onFileClick: (e: React.MouseEvent, file: Inode) => void;
    onFileDoubleClick: (file: Inode) => void;
    onFileContextMenu?: (e: React.MouseEvent, file: Inode) => void;
    onFileFocus?: (file: Inode) => void;
    onDropToFolder?: (inos: any[], targetFolder: Inode) => void;
    /** Drop landed on empty space or a non-folder tile: move into the current directory. */
    onDropToCurrent?: (inos: number[]) => void;
    isMobile?: boolean;
    /** Touch selection mode: show the per-tile checkboxes selection gestures are scoped to. */
    selectionActive?: boolean;
    /** Folder currently hovered by a touch drag-move (highlight only). */
    touchDropTargetIno?: number | null;
    focusedFileId?: React.Key | null;
    isCreatingFolder?: boolean;
    createItemKind?: 'folder' | 'file';
    newFolderName?: string;
    setNewFolderName?: (name: string) => void;
    newFolderInputRef?: React.RefObject<HTMLInputElement | null>;
    onConfirmCreateFolder?: () => void;
    onCancelCreateFolder?: () => void;
    /**
     * The element that scrolls this grid. Given it, rows far from the
     * viewport are replaced by spacers once the folder is large enough — see
     * `utils/windowing.ts`. Without it the grid renders every tile, which is
     * what it always did.
     */
    scrollContainerRef?: React.RefObject<HTMLElement | null>;
}

const FileGridInner: React.FC<FileGridProps> = ({
    files,
    selectedFiles,
    loading,
    onFileClick,
    onFileDoubleClick,
    onFileContextMenu,
    onFileFocus,
    onDropToFolder,
    onDropToCurrent,
    isMobile,
    selectionActive,
    touchDropTargetIno,
    focusedFileId,
    isCreatingFolder,
    createItemKind = 'folder',
    newFolderName,
    setNewFolderName,
    newFolderInputRef,
    onConfirmCreateFolder,
    onCancelCreateFolder,
    scrollContainerRef,
}) => {
    const { t } = useTranslation();
    const gridRef = React.useRef<HTMLDivElement | null>(null);
    const [dragOverIno, setDragOverIno] = React.useState<any | null>(null);
    const springLoadTimerRef = React.useRef<NodeJS.Timeout | null>(null);
    const lastTapRef = React.useRef<{ id: any, time: number } | null>(null);
    // `selectedFiles.some(...)` per tile is O(files x selection); a set makes
    // the whole pass linear.
    const selectedIds = React.useMemo(
        () => new Set(selectedFiles.map(f => f.id)),
        [selectedFiles]
    );

    const getScrollElement = React.useCallback(
        () => scrollContainerRef?.current ?? null,
        [scrollContainerRef]
    );
    const getRowsElement = React.useCallback(() => gridRef.current, []);
    const metrics = useRowMetrics({
        enabled: files.length >= WINDOWING_MIN_ITEMS,
        itemCount: files.length,
        getScrollElement,
        getRowsElement,
        rowSelector: '[data-file-id]',
    });
    // Derived during render so the keyboard-focused tile is mounted in the
    // same commit that focuses it — scrollFileIntoView looks it up by
    // `data-file-id` immediately afterwards.
    const focusedIndex = React.useMemo(
        () => (focusedFileId == null ? -1 : files.findIndex((file) => file.id === focusedFileId)),
        [files, focusedFileId]
    );
    const { startIndex, endIndex, paddingTop, paddingBottom, renderingAll } = React.useMemo(
        () => computeWindow({ itemCount: files.length, ...metrics, ensureIndex: focusedIndex }),
        [files.length, metrics, focusedIndex]
    );
    const visibleFiles = React.useMemo(
        () => (renderingAll ? files : files.slice(startIndex, endIndex + 1)),
        [files, renderingAll, startIndex, endIndex]
    );

    const handleFileTap = useEventCallback((e: React.MouseEvent, file: Inode) => {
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
    });

    const handleContextMenu = useEventCallback((e: React.MouseEvent, file: Inode) => {
        onFileContextMenu?.(e, file);
    });

    const handleDragStart = useEventCallback((e: React.DragEvent, file: Inode) => {
        const isSelected = selectedIds.has(file.id);
        const inos = isSelected ? selectedFiles.map(f => f.id) : [file.id];

        e.dataTransfer.setData('application/json', JSON.stringify(inos));
        e.dataTransfer.effectAllowed = 'move';
    });

    const handleDragOver = useEventCallback((e: React.DragEvent, target: Inode) => {
        if (target.kind === 'Directory') {
            e.preventDefault();
            if (dragOverIno !== target.id) {
                setDragOverIno(target.id);

                // Spring-loading for folders
                if (springLoadTimerRef.current) clearTimeout(springLoadTimerRef.current);
                springLoadTimerRef.current = setTimeout(() => {
                    onFileDoubleClick(target);
                    setDragOverIno(null);
                }, 600);
            }
        }
    });

    const handleDragLeave = useEventCallback(() => {
        setDragOverIno(null);
        if (springLoadTimerRef.current) {
            clearTimeout(springLoadTimerRef.current);
            springLoadTimerRef.current = null;
        }
    });

    const handleDrop = useEventCallback((e: React.DragEvent, target: Inode) => {
        e.preventDefault();
        setDragOverIno(null);
        if (springLoadTimerRef.current) {
            clearTimeout(springLoadTimerRef.current);
            springLoadTimerRef.current = null;
        }
        if (target.kind === 'Directory' && onDropToFolder) {
            e.stopPropagation();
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
    });

    // Internal drags only — OS file drags keep bubbling to the upload zone.
    const isInternalDrag = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('application/json');

    const handleContainerDragOver = (e: React.DragEvent) => {
        if (isInternalDrag(e)) e.preventDefault();
    };

    // Drops on empty space or non-folder tiles land in the current directory
    // (folder tiles stopPropagation before this fires).
    const handleContainerDrop = (e: React.DragEvent) => {
        if (!isInternalDrag(e) || !onDropToCurrent) return;
        e.preventDefault();
        try {
            const data = e.dataTransfer.getData('application/json');
            if (!data) return;
            const inos = (JSON.parse(data) as any[]).map(Number).filter(Number.isFinite);
            if (inos.length > 0) onDropToCurrent(inos);
        } catch (err) {
            console.error("Drop failed:", err);
        }
    };

    return (
        <div
            ref={gridRef}
            className="file-grid file-grid-container"
            onDragOver={handleContainerDragOver}
            onDrop={handleContainerDrop}
        >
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
                    <div className="file-grid-info" style={{ gap: 'var(--space-4)' }}>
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
                                borderRadius: 'var(--radius-1)',
                                padding: 'var(--space-3) var(--space-4)',
                                fontSize: 'var(--text-2)',
                                textAlign: 'center'
                            }}
                        />
                        <div style={{ display: 'flex', justifyContent: 'center', gap: 'var(--space-3)' }}>
                            <button onClick={() => onConfirmCreateFolder?.()} className="glass" style={{ padding: 'var(--space-2)', borderRadius: 'var(--radius-1)', cursor: 'pointer', color: 'var(--success)' }}>
                                <Check size={14} />
                            </button>
                            <button onClick={() => onCancelCreateFolder?.()} className="glass" style={{ padding: 'var(--space-2)', borderRadius: 'var(--radius-1)', cursor: 'pointer', color: 'var(--danger)' }}>
                                <X size={14} />
                            </button>
                        </div>
                    </div>
                </motion.div>
            )}
            {/* Spacers stand in for the rows outside the window. They span the
                full track list so the grid keeps its column alignment. */}
            {paddingTop > 0 && (
                <div aria-hidden style={{ gridColumn: '1 / -1', height: `${paddingTop}px` }} />
            )}
            {visibleFiles.map((file) => (
                <FileGridCard
                    key={file.id}
                    file={file}
                    isSelected={selectedIds.has(file.id)}
                    isDragOver={dragOverIno === file.id || touchDropTargetIno === file.id}
                    isFocused={focusedFileId === file.id}
                    selectionActive={selectionActive}
                    isMobile={isMobile}
                    onTap={handleFileTap}
                    onContextMenu={handleContextMenu}
                    onDragStart={handleDragStart}
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                />
            ))}
            {paddingBottom > 0 && (
                <div aria-hidden style={{ gridColumn: '1 / -1', height: `${paddingBottom}px` }} />
            )}
            {files.length === 0 && !loading && !isCreatingFolder && (
                <div className="file-grid-empty">
                    <div className="file-grid-empty-icon"><HardDrive size={48} className="file-grid-empty-icon-svg" /></div>
                    {t('explorer.noFiles')}
                </div>
            )}
        </div>
    );
};

export const FileGrid = React.memo(FileGridInner);
FileGrid.displayName = 'FileGrid';

export default FileGrid;
