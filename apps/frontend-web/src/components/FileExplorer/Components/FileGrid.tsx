import React, { useId } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { HardDrive, Play, Image as ImageIcon, Music, FolderPlus, Check, X, FileText } from 'lucide-react';
import type { Inode } from '../../../types';
import { isImageFile, isVideoFile, isAudioFile, isExecutableIconFile, formatSize } from '../../../utils/fileUtils';
import { useWebmSound } from '../utils/webmSound';
import { Thumbnail } from './Thumbnail';
import { FileIcon } from './FileIcon';
import { useTranslation } from 'react-i18next';
import { useEventCallback } from '../../../hooks/useEventCallback';
import { UPLOAD_DROP_ZONE_ATTR, useFolderDropTargets } from '../utils/useFolderDropTargets';
import { beginRowDrag } from '../utils/internalRowDrag';
import { useRowMetrics } from '../utils/useRowWindow';
import { WINDOWING_MIN_ITEMS, computeWindow } from '../utils/windowing';
import styles from './FileGrid.module.css';
import { fileOptionId } from './fileOptionId';

interface FileGridCardProps {
    file: Inode;
    isSelected: boolean;
    isDragOver: boolean;
    isFocused: boolean;
    /** A folder whose size is still being counted: "…" rather than 0. */
    sizePending: boolean;
    /** Whether the tile scales in as it mounts. Off in a folder large enough to window, where tiles mount on every scroll. */
    animated: boolean;
    /** The tile's `id`, which the explorer names with `aria-activedescendant`. */
    optionId: string;
    selectionActive?: boolean;
    isMobile?: boolean;
    onTap: (e: React.MouseEvent, file: Inode) => void;
    onContextMenu: (e: React.MouseEvent, file: Inode) => void;
    onDragStart: (e: React.DragEvent, file: Inode) => void;
    onDragOver: (e: React.DragEvent, file: Inode) => void;
    onDragLeave: (e: React.DragEvent) => void;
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
    sizePending,
    animated,
    optionId,
    selectionActive,
    isMobile,
    onTap,
    onContextMenu,
    onDragStart,
    onDragOver,
    onDragLeave,
    onDrop,
}) => {
    const sound = useWebmSound(file);
    const cardClassName = `file-grid-card${isSelected ? ' is-selected' : ''}${isDragOver ? ' is-dragover' : ''}`;
    const previewClassName = `file-grid-preview ${file.kind === 'Directory' ? 'is-directory' : 'is-file'}`;

    return (
        <motion.div
            id={optionId}
            role="option"
            aria-selected={isSelected}
            data-file-id={file.id}
            // A tile is no wider than its icon and name, so all of it takes
            // files from the OS (a list row takes them on the name only).
            {...{ [UPLOAD_DROP_ZONE_ATTR]: '' }}
            initial={animated ? { opacity: 0, scale: 0.9 } : false}
            animate={{ opacity: 1, scale: 1 }}
            whileHover={{ y: -4, background: 'var(--surface-hover)' }}
            onClick={(e) => onTap(e, file)}
            onContextMenu={(e) => onContextMenu(e, file)}
            draggable={!isMobile}
            onDragStart={(e: unknown) => onDragStart(e as React.DragEvent, file)} // motion types this as its own pan gesture; with `draggable` it is the browser's
            onDragOver={(e) => onDragOver(e, file)}
            onDragLeave={onDragLeave}
            onDrop={(e) => onDrop(e, file)}
            className={`${cardClassName} ${styles.card} ${isFocused ? styles.cardFocused : styles.cardUnfocused}`}
        >
            <AnimatePresence initial={false}>
                {selectionActive && (
                    <motion.div
                        data-file-check
                        initial={{ opacity: 0, scale: 0.4 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.4 }}
                        transition={{ duration: 0.15, ease: 'easeOut' }}
                        className={styles.checkHitArea}
                    >
                        <div
                            className={`${styles.checkbox} ${isSelected ? styles.checkboxSelected : styles.checkboxUnselected}`}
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
                            {isVideoFile(file.name) && !sound ? <Play size={12} fill="currentColor" /> : isAudioFile(file.name) || sound ? <Music size={12} /> : <ImageIcon size={12} />}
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
                    {sizePending ? '…' : formatSize(file.size)}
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
    /** Folder sizes may still come (`useDirectoryListing`): a folder reading 0 shows "…". */
    sizesPending?: boolean;
    onFileClick: (e: React.MouseEvent, file: Inode) => void;
    onFileDoubleClick: (file: Inode) => void;
    onFileContextMenu?: (e: React.MouseEvent, file: Inode) => void;
    onFileFocus?: (file: Inode) => void;
    onDropToFolder?: (inos: number[], targetFolder: Inode) => void;
    /** Drop landed on empty space or a non-folder tile: move into the current directory. */
    onDropToCurrent?: (inos: number[]) => void;
    /** Files from the OS dropped onto a folder tile: upload them into it. */
    onUploadToFolder?: (entries: FileSystemEntry[], targetFolder: Inode) => void;
    /** The folder OS files would now go into, or null for the open folder. */
    onUploadTargetChange?: (folder: Inode | null) => void;
    isMobile?: boolean;
    /** Touch selection mode: show the per-tile checkboxes selection gestures are scoped to. */
    selectionActive?: boolean;
    /** Folder currently hovered by a touch drag-move (highlight only). */
    touchDropTargetIno?: number | null;
    focusedFileId?: React.Key | null;
    /** Prefix of the tiles' `id`s (fileOptionId); the explorer passes the one it points at. */
    optionIdPrefix?: string;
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
    sizesPending = false,
    onFileClick,
    onFileDoubleClick,
    onFileContextMenu,
    onFileFocus,
    onDropToFolder,
    onDropToCurrent,
    onUploadToFolder,
    onUploadTargetChange,
    isMobile,
    selectionActive,
    touchDropTargetIno,
    focusedFileId,
    optionIdPrefix,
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
    const ownPrefix = useId();
    const idPrefix = optionIdPrefix ?? ownPrefix;
    const gridRef = React.useRef<HTMLDivElement | null>(null);
    const lastTapRef = React.useRef<{ id: number, time: number } | null>(null);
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

        beginRowDrag(inos, e.dataTransfer);
        e.dataTransfer.effectAllowed = 'move';
    });

    const {
        dragOverIno,
        handleDragOver,
        handleDragLeave,
        handleDrop,
        handleContainerDragOver,
        handleContainerDrop,
    } = useFolderDropTargets({ onOpenFolder: onFileDoubleClick, onDropToFolder, onDropToCurrent, onUploadToFolder, onUploadTargetChange });

    return (
        <div
            ref={gridRef}
            className="file-grid file-grid-container"
            role="listbox"
            aria-multiselectable="true"
            aria-label={t('explorer.fileList')}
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
                    <div className={`file-grid-info ${styles.draftInfo}`}>
                        <input
                            ref={newFolderInputRef}
                            type="text"
                            value={newFolderName}
                            onChange={(e) => setNewFolderName?.(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') onConfirmCreateFolder?.();
                                if (e.key === 'Escape') onCancelCreateFolder?.();
                            }}
                            className={`glass-input ${styles.draftNameInput}`}
                        />
                        <div className={styles.draftActions}>
                            <button
                                type="button"
                                onClick={() => onConfirmCreateFolder?.()}
                                aria-label={t('explorer.newFolderCreate')}
                                title={t('explorer.newFolderCreate')}
                                className={`glass ${styles.draftConfirmButton}`}
                            >
                                <Check size={14} />
                            </button>
                            <button
                                type="button"
                                onClick={() => onCancelCreateFolder?.()}
                                aria-label={t('common.cancel')}
                                title={t('common.cancel')}
                                className={`glass ${styles.draftCancelButton}`}
                            >
                                <X size={14} />
                            </button>
                        </div>
                    </div>
                </motion.div>
            )}
            {/* Spacers stand in for the rows outside the window. They span the
                full track list so the grid keeps its column alignment. */}
            {paddingTop > 0 && (
                <div aria-hidden className={styles.windowSpacer} style={{ height: `${paddingTop}px` }} />
            )}
            {visibleFiles.map((file) => (
                <FileGridCard
                    key={file.id}
                    file={file}
                    isSelected={selectedIds.has(file.id)}
                    isDragOver={dragOverIno === file.id || touchDropTargetIno === file.id}
                    isFocused={focusedFileId === file.id}
                    sizePending={sizesPending && file.kind === 'Directory' && file.size === 0}
                    animated={files.length < WINDOWING_MIN_ITEMS}
                    optionId={fileOptionId(idPrefix, file.id)}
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
                <div aria-hidden className={styles.windowSpacer} style={{ height: `${paddingBottom}px` }} />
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
