import React, { useId } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Folder, Check, X, ChevronUp, ChevronDown, Play, HardDrive, FileText, Trash2 } from 'lucide-react';
import type { Inode } from '../../../types';
import { isImageFile, isVideoFile, isAudioFile, isExecutableIconFile, formatSize } from '../../../utils/fileUtils';
import { kindLabelOf } from '../../../utils/fileExtensions';
import { useWebmSound } from '../utils/webmSound';
import { Thumbnail } from './Thumbnail';
import { FileIcon } from './FileIcon';
import { SWIPE_ACTION_WIDTH, type RowSwipeState } from '../utils/useRowSwipeActions';
import { useTranslation } from 'react-i18next';
import { useEventCallback } from '../../../hooks/useEventCallback';
import { UPLOAD_DROP_ZONE_ATTR, useFolderDropTargets } from '../utils/useFolderDropTargets';
import { beginRowDrag } from '../utils/internalRowDrag';
import { useRowMetrics } from '../utils/useRowWindow';
import { WINDOWING_MIN_ITEMS, computeWindow } from '../utils/windowing';
import OverlayScrollbar from '../../common/OverlayScrollbar';
import styles from './FileList.module.css';
import { fileOptionId } from './fileOptionId';

export interface SortConfig {
    key: string;
    direction: 'asc' | 'desc';
}

/**
 * The columns you can sort by, in the order they are offered.
 *
 * Two places offer them now: the column header below WIDE-and-up, and the
 * search row's sort menu below it, where the header is hidden. They read the
 * same list so a column cannot be sortable in one and missing in the other.
 */
export const SORT_KEYS = ['name', 'kind', 'size', 'mtime'] as const;

interface FileListRowProps {
    file: Inode;
    isSelected: boolean;
    isFocused: boolean;
    isDropTarget: boolean;
    /** A folder whose size is still being counted: "…" rather than 0. */
    sizePending: boolean;
    /**
     * Whether the row fades in and out. Off in a folder large enough to
     * window: rows mount and unmount on every scroll there, and each one
     * animating (and measured on its way out) made scrolling heavy.
     */
    animated: boolean;
    /** The row's `id`, which the explorer names with `aria-activedescendant`. */
    optionId: string;
    /** Pixels the row is pulled out by (iOS-style swipe reveal). */
    reveal: number;
    isSwiped?: boolean;
    swipeOpen: boolean;
    swipeDragging: boolean;
    selectionActive?: boolean;
    isMobile?: boolean;
    deleteLabel: string;
    onTap: (e: React.MouseEvent, file: Inode) => void;
    onContextMenu: (e: React.MouseEvent, file: Inode) => void;
    onDragStart: (e: React.DragEvent, file: Inode) => void;
    onDragOver: (e: React.DragEvent, file: Inode) => void;
    onDragLeave: (e: React.DragEvent) => void;
    onDrop: (e: React.DragEvent, file: Inode) => void;
    onSwipeDeleteRow: (file: Inode) => void;
}

/**
 * One row.
 *
 * Memoized so a state change in FileExplorer only re-renders the rows whose
 * own flags moved. Depends on every callback prop keeping a stable identity —
 * hence useEventCallback in the parent rather than inline arrows.
 */
const FileListRow = React.memo<FileListRowProps>(({
    file,
    isSelected,
    isFocused,
    isDropTarget,
    sizePending,
    animated,
    optionId,
    reveal,
    isSwiped,
    swipeOpen,
    swipeDragging,
    selectionActive,
    isMobile,
    deleteLabel,
    onTap,
    onContextMenu,
    onDragStart,
    onDragOver,
    onDragLeave,
    onDrop,
    onSwipeDeleteRow,
}) => {
    const { t } = useTranslation();
    const sound = useWebmSound(file);
    // The panel is exactly as wide as the gap the row has been pulled out of,
    // so both must move as one.
    const swipeTransition = swipeDragging
        ? { duration: 0 }
        : { type: 'spring' as const, stiffness: 520, damping: 42 };

    return (
        <motion.div
            role="none"
            className="file-list-swipe-wrap"
            data-swipe-open={swipeOpen ? 'true' : undefined}
            initial={animated ? { opacity: 0, y: 5 } : false}
            animate={{ opacity: 1, y: 0 }}
            exit={animated ? { opacity: 0, y: -5 } : undefined}
        >
            {isSwiped && (
                <motion.div
                    data-swipe-actions="true"
                    className="file-list-swipe-actions"
                    initial={{ width: 0 }}
                    animate={{ width: reveal }}
                    transition={swipeTransition}
                >
                    <button
                        type="button"
                        className="file-list-swipe-delete"
                        style={{ width: SWIPE_ACTION_WIDTH }}
                        onClick={(e) => {
                            e.stopPropagation();
                            onSwipeDeleteRow(file);
                        }}
                    >
                        <Trash2 size={18} />
                        <span>{deleteLabel}</span>
                    </button>
                </motion.div>
            )}
            {/* An option of the list: the explorer's container keeps the
                keyboard and points at the row under its cursor. */}
            <motion.div
                id={optionId}
                role="option"
                aria-selected={isSelected}
                data-file-id={file.id}
                animate={{ x: -reveal }}
                transition={{ x: swipeTransition }}
                onClick={(e) => onTap(e, file)}
                onContextMenu={(e) => onContextMenu(e, file)}
                // Selection, focus and drop states are CSS classes, not inline
                // styles: an inline background would outrank the :hover rule,
                // and framer must stay the only writer of `transform` here so
                // its swipe animation has no CSS transition to fight.
                className={[
                    'file-list-row', 'file-list-grid-row', 'ui-list-row',
                    isSelected && 'selected',
                    isFocused && 'focused',
                    isDropTarget && 'drop-target',
                ].filter(Boolean).join(' ')}
                draggable={!isMobile}
                onDragStart={(e: unknown) => onDragStart(e as React.DragEvent, file)} // motion types this as its own pan gesture; with `draggable` it is the browser's
                onDragOver={(e) => onDragOver(e, file)}
                onDragLeave={onDragLeave}
                onDrop={(e) => onDrop(e, file)}
            >
            {selectionActive && (
                <div
                    data-file-check
                    className={styles.checkHitArea}
                />
            )}
            <div className={styles.nameCell}>
                <AnimatePresence initial={false}>
                    {selectionActive && (
                        <motion.div
                            // marginRight compensates the flex gap while
                            // collapsed so the row slides smoothly.
                            initial={{ width: 0, marginRight: -12, opacity: 0, scale: 0.4 }}
                            animate={{ width: 28, marginRight: 0, opacity: 1, scale: 1 }}
                            exit={{ width: 0, marginRight: -12, opacity: 0, scale: 0.4 }}
                            transition={{ duration: 0.18, ease: 'easeOut' }}
                            className={styles.checkboxSlot}
                        >
                            <div
                                className={`${styles.checkbox} ${isSelected ? styles.checkboxSelected : styles.checkboxUnselected}`}
                            >
                                {isSelected && <Check size={13} strokeWidth={3} />}
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>
                {/* Files from the OS go into a folder only when dropped on
                    its icon or name; the rest of the row belongs to the open
                    folder (explorer-upload-drop-target-2026-12-16.md). */}
                <span className={styles.uploadDropZone} {...{ [UPLOAD_DROP_ZONE_ATTR]: '' }}>
                {/* Both branches occupy the same fixed slot. A bare 18px glyph
                    next to a 24px thumbnail box used to leave the filename -
                    and the row height - sitting at two different places
                    depending on whether the file had a thumbnail. */}
                {(isImageFile(file.name) || isVideoFile(file.name) || isAudioFile(file.name) || isExecutableIconFile(file.name)) && file.file_uuid ? (
                    <div className="file-list-icon-slot file-list-icon-slot--thumb">
                        <Thumbnail file={file} size={24} fallbackIconSize={18} />
                        {isVideoFile(file.name) && !sound && (
                            <div className="file-list-thumb-badge">
                                <Play size={8} fill="currentColor" />
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="file-list-icon-slot">
                        <FileIcon file={file} size={18} />
                    </div>
                )}
                <span className={`ui-text-ellipsis ${styles.fileName}`}>{file.name}</span>
                </span>
            </div>
            <div className={`file-list-cell-kind ${styles.kindCell}`}>{kindLabelOf(file, t)}</div>
            <div className="file-list-cell-size">
                {sizePending ? '…' : formatSize(file.size)}
            </div>
                <div className={`file-list-cell-modified ${styles.modifiedCell}`}>
                    {new Date(file.mtime).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                </div>
            </motion.div>
        </motion.div>
    );
});
FileListRow.displayName = 'FileListRow';

interface FileListProps {
    files: Inode[];
    selectedFiles: Inode[];
    sortConfig: SortConfig;
    onSort: (key: string) => void;
    onFileClick: (e: React.MouseEvent, file: Inode) => void;
    onFileDoubleClick: (file: Inode) => void;
    onFileContextMenu?: (e: React.MouseEvent, file: Inode) => void;

    // Create item props
    isCreatingFolder?: boolean;
    createItemKind?: 'folder' | 'file';
    newFolderName?: string;
    setNewFolderName?: (name: string) => void;
    newFolderInputRef?: React.RefObject<HTMLInputElement | null>;
    onConfirmCreateFolder?: () => void;
    onCancelCreateFolder?: () => void;
    onFileFocus?: (file: Inode) => void;

    onDropToFolder?: (inos: number[], targetFolder: Inode) => void;
    /** Drop landed on empty space or a non-folder row: move into the current directory. */
    onDropToCurrent?: (inos: number[]) => void;
    /** Files from the OS dropped onto a folder row: upload them into it. */
    onUploadToFolder?: (entries: FileSystemEntry[], targetFolder: Inode) => void;
    /** The folder OS files would now go into, or null for the open folder. */
    onUploadTargetChange?: (folder: Inode | null) => void;
    loading?: boolean;
    /** Folder sizes may still come (`useDirectoryListing`): a folder reading 0 shows "…". */
    sizesPending?: boolean;
    isMobile?: boolean;
    /** Touch selection mode: show the per-row checkboxes selection gestures are scoped to. */
    selectionActive?: boolean;
    /** Folder currently hovered by a touch drag-move (highlight only). */
    touchDropTargetIno?: number | null;
    focusedFileId?: React.Key | null;
    /** Prefix of the rows' `id`s (fileOptionId); the explorer passes the one it points at. */
    optionIdPrefix?: string;
    /** Row currently pulled open by a swipe (iOS-style reveal), if any. */
    swipe?: RowSwipeState;
    /** Slide the swiped row home again. */
    onSwipeClose?: () => void;
    /** Delete requested from the swipe action panel. */
    onSwipeDelete?: (file: Inode) => void;
}

const FileListInner: React.FC<FileListProps> = ({
    files, selectedFiles, sortConfig, onSort, onFileClick, onFileDoubleClick,
    onFileContextMenu,
    isCreatingFolder, createItemKind = 'folder', newFolderName, setNewFolderName, newFolderInputRef, onConfirmCreateFolder, onCancelCreateFolder,
    onFileFocus,
    onDropToFolder,
    onDropToCurrent,
    onUploadToFolder,
    onUploadTargetChange,
    loading,
    sizesPending = false,
    isMobile,
    selectionActive,
    touchDropTargetIno,
    focusedFileId,
    optionIdPrefix,
    swipe,
    onSwipeClose,
    onSwipeDelete
}) => {
    const { t } = useTranslation();
    const ownPrefix = useId();
    const idPrefix = optionIdPrefix ?? ownPrefix;
    const scrollRef = React.useRef<HTMLDivElement | null>(null);
    const lastTapRef = React.useRef<{ id: number, time: number } | null>(null);
    // `selectedFiles.some(...)` per row is O(files x selection); a set makes
    // the whole pass linear.
    const selectedIds = React.useMemo(
        () => new Set(selectedFiles.map(f => f.id)),
        [selectedFiles]
    );

    // Rows far from the viewport become two spacers once the folder is large
    // enough to make it worth it; see utils/windowing.ts. The list scrolls
    // itself, so unlike the grid it needs no ref handed down.
    const getScrollElement = React.useCallback(() => scrollRef.current, []);
    const metrics = useRowMetrics({
        enabled: files.length >= WINDOWING_MIN_ITEMS,
        itemCount: files.length,
        getScrollElement,
        getRowsElement: getScrollElement,
        rowSelector: '.file-list-swipe-wrap',
        columns: 1,
    });
    // Derived during render so the keyboard-focused row is mounted in the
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
    const deleteLabel = t('common.delete');
    const animated = files.length < WINDOWING_MIN_ITEMS;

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

    const handleSwipeDeleteRow = useEventCallback((file: Inode) => {
        onSwipeClose?.();
        onSwipeDelete?.(file);
    });

    const handleDragStart = useEventCallback((e: React.DragEvent, file: Inode) => {
        // If dragging an item that's not selected, we just drag that item.
        // If dragging an item that IS selected, we drag all selected items.
        const isSelected = selectedIds.has(file.id);
        const inos = isSelected ? selectedFiles.map(f => f.id) : [file.id];

        beginRowDrag(inos, e.dataTransfer);
        e.dataTransfer.effectAllowed = 'move';

        // Optional: set a drag image or ghost effect
    });

    const {
        dragOverIno,
        handleDragOver,
        handleDragLeave,
        handleDrop,
        handleContainerDragOver,
        handleContainerDrop,
    } = useFolderDropTargets({ onOpenFolder: onFileDoubleClick, onDropToFolder, onDropToCurrent, onUploadToFolder, onUploadTargetChange });

    const rows = visibleFiles.map((file) => (
        <FileListRow
            key={file.id}
            file={file}
            isSelected={selectedIds.has(file.id)}
            isFocused={focusedFileId === file.id}
            isDropTarget={dragOverIno === file.id || touchDropTargetIno === file.id}
            sizePending={sizesPending && file.kind === 'Directory' && file.size === 0}
            animated={animated}
            optionId={fileOptionId(idPrefix, file.id)}
            reveal={swipe?.fileId === file.id ? swipe.reveal : 0}
            swipeOpen={swipe?.fileId === file.id && Boolean(swipe?.open)}
            swipeDragging={Boolean(swipe?.dragging)}
            isSwiped={swipe?.fileId === file.id}
            selectionActive={selectionActive}
            isMobile={isMobile}
            deleteLabel={deleteLabel}
            onTap={handleFileTap}
            onContextMenu={handleContextMenu}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onSwipeDeleteRow={handleSwipeDeleteRow}
        />
    ));

    return (
        <div
            className="ui-list-panel file-list-panel"
            onDragOver={handleContainerDragOver}
            onDrop={handleContainerDrop}
        >
            {/* Header */}
            <div className="file-list-header file-list-grid-header ui-list-header">
                {SORT_KEYS.map((key) => {
                    const column = t(`explorer.sort.${key}`);
                    // The order is the chevron's to show, and the name's to say.
                    const name = sortConfig.key === key
                        ? t('explorer.sort.columnState', { column, order: t(sortConfig.direction === 'asc' ? 'explorer.sort.ascending' : 'explorer.sort.descending') })
                        : t('explorer.sort.byColumn', { column });
                    return (
                        <button
                            type="button"
                            key={key}
                            className={`ui-plain-button file-list-header-column file-list-header-column-${key} ${styles.sortHeader} ${(sortConfig.key === key) ? styles.sortHeaderActive : styles.sortHeaderInactive}`}
                            onClick={() => onSort(key)}
                            aria-label={name}
                            title={name}
                        >
                            {column}
                            {sortConfig.key === key && (
                                sortConfig.direction === 'asc' ? <ChevronUp size={12} /> : <ChevronDown size={12} />
                            )}
                        </button>
                    );
                })}
            </div>

            <div
                ref={scrollRef}
                className="ui-list-scroll ui-oscroll"
                role="listbox"
                aria-multiselectable="true"
                aria-label={t('explorer.fileList')}
                data-file-scroll-region="true"
                // A tap anywhere in the list closes an open swipe panel
                // instead of acting on the row (taps outside the list are
                // handled by useRowSwipeActions).
                onClickCapture={(e) => {
                    if (!swipe?.open) return;
                    if (e.target instanceof Element && e.target.closest('[data-swipe-actions]')) return;
                    e.stopPropagation();
                    onSwipeClose?.();
                }}
            >
                {/* Spacers stand outside AnimatePresence: it renders only the
                    keyed children it tracks, so a plain div placed inside is
                    dropped and the list loses its scroll height. */}
                {paddingTop > 0 && <div aria-hidden style={{ height: `${paddingTop}px` }} />}
                <AnimatePresence mode="popLayout">
                    {isCreatingFolder && (
                        <motion.div
                            data-file-create-row="true"
                            initial={{ opacity: 0, y: -10 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -10 }}
                            className="file-list-row file-list-row--draft file-list-grid-row"
                        >
                            <div className={styles.draftContent}>
                                <div className={styles.draftEntry}>
                                    {createItemKind === 'file' ? (
                                        <FileText size={18} className={styles.draftIcon} />
                                    ) : (
                                        <Folder size={18} className={styles.draftIcon} />
                                    )}
                                    <div className={styles.draftControls}>
                                        <input
                                            ref={newFolderInputRef}
                                            type="text"
                                            value={newFolderName}
                                            onChange={(e) => setNewFolderName?.(e.target.value)}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') onConfirmCreateFolder?.();
                                                if (e.key === 'Escape') onCancelCreateFolder?.();
                                            }}
                                            className={styles.draftNameInput}
                                        />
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
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>
                {/* A large folder's rows stay out of AnimatePresence: it would
                    hold and measure every row the window drops. */}
                {animated ? (
                    <AnimatePresence mode="popLayout">
                        {rows}
                        {files.length === 0 && !loading && (
                            <div className={styles.emptyState}>
                                <div className={styles.emptyIconSlot}><HardDrive size={48} className={styles.emptyIcon} /></div>
                                {t('explorer.noFiles')}
                            </div>
                        )}
                    </AnimatePresence>
                ) : rows}
                {paddingBottom > 0 && <div aria-hidden style={{ height: `${paddingBottom}px` }} />}
            </div>
            <OverlayScrollbar targetRef={scrollRef} />
        </div>
    );
};

export const FileList = React.memo(FileListInner);
FileList.displayName = 'FileList';

export default FileList;
