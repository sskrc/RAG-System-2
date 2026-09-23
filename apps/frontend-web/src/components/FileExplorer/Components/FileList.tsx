import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Folder, Check, X, ChevronUp, ChevronDown, Play, HardDrive, FileText, Trash2 } from 'lucide-react';
import type { Inode } from '../../../types';
import { isImageFile, isVideoFile, isAudioFile, isExecutableIconFile, formatSize } from '../../../utils/fileUtils';
import { Thumbnail } from './Thumbnail';
import { FileIcon } from './FileIcon';
import { SWIPE_ACTION_WIDTH, type RowSwipeState } from '../utils/useRowSwipeActions';
import { useTranslation } from 'react-i18next';
import { useEventCallback } from '../../../hooks/useEventCallback';
import { useRowMetrics } from '../utils/useRowWindow';
import { WINDOWING_MIN_ITEMS, computeWindow } from '../utils/windowing';
import OverlayScrollbar from '../../common/OverlayScrollbar';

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
    onDragLeave: () => void;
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
    // The panel is exactly as wide as the gap the row has been pulled out of,
    // so both must move as one.
    const swipeTransition = swipeDragging
        ? { duration: 0 }
        : { type: 'spring' as const, stiffness: 520, damping: 42 };

    return (
        <motion.div
            className="file-list-swipe-wrap"
            data-swipe-open={swipeOpen ? 'true' : undefined}
            initial={{ opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -5 }}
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
            <motion.div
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
                onDragStart={(e: any) => onDragStart(e, file)}
                onDragOver={(e: any) => onDragOver(e, file)}
                onDragLeave={onDragLeave}
                onDrop={(e: any) => onDrop(e, file)}
            >
            {selectionActive && (
                <div
                    data-file-check
                    style={{
                        // Invisible hit area: everything left of the
                        // file icon (row padding + checkbox + gap; the
                        // icon starts at 56px on mobile) acts as the
                        // checkbox for taps and sweep starts.
                        position: 'absolute',
                        left: 0,
                        top: 0,
                        bottom: 0,
                        width: '56px',
                        zIndex: 1
                    }}
                />
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', minWidth: 0, flex: 1 }}>
                <AnimatePresence initial={false}>
                    {selectionActive && (
                        <motion.div
                            // marginRight compensates the flex gap while
                            // collapsed so the row slides smoothly.
                            initial={{ width: 0, marginRight: -12, opacity: 0, scale: 0.4 }}
                            animate={{ width: 28, marginRight: 0, opacity: 1, scale: 1 }}
                            exit={{ width: 0, marginRight: -12, opacity: 0, scale: 0.4 }}
                            transition={{ duration: 0.18, ease: 'easeOut' }}
                            style={{
                                flexShrink: 0,
                                // Full row height as the tap/sweep hit area.
                                alignSelf: 'stretch',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center'
                            }}
                        >
                            <div
                                style={{
                                    width: '20px',
                                    height: '20px',
                                    borderRadius: '50%',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    background: isSelected ? 'var(--accent-primary)' : 'transparent',
                                    border: isSelected ? '2px solid var(--accent-primary)' : '2px solid var(--border-strong)',
                                    color: 'var(--text-on-accent)',
                                    transition: 'all var(--duration-fast) var(--ease-standard)',
                                    flexShrink: 0
                                }}
                            >
                                {isSelected && <Check size={13} strokeWidth={3} />}
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>
                {/* Both branches occupy the same fixed slot. A bare 18px glyph
                    next to a 24px thumbnail box used to leave the filename -
                    and the row height - sitting at two different places
                    depending on whether the file had a thumbnail. */}
                {(isImageFile(file.name) || isVideoFile(file.name) || isAudioFile(file.name) || isExecutableIconFile(file.name)) && file.file_uuid ? (
                    <div className="file-list-icon-slot file-list-icon-slot--thumb">
                        <Thumbnail file={file} size={24} fallbackIconSize={18} />
                        {isVideoFile(file.name) && (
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
                <span className="ui-text-ellipsis" style={{ fontWeight: 'var(--weight-medium)', color: 'var(--text-primary)' }}>{file.name}</span>
            </div>
            <div className="file-list-cell-kind" style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>{file.kind}</div>
            <div className="file-list-cell-size">
                {file.kind === 'Directory' && file.storage_mode !== 'Object' ? '--' : formatSize(file.size)}
            </div>
                <div className="file-list-cell-modified" style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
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

    onDropToFolder?: (inos: any[], targetFolder: Inode) => void;
    /** Drop landed on empty space or a non-folder row: move into the current directory. */
    onDropToCurrent?: (inos: number[]) => void;
    loading?: boolean;
    isMobile?: boolean;
    /** Touch selection mode: show the per-row checkboxes selection gestures are scoped to. */
    selectionActive?: boolean;
    /** Folder currently hovered by a touch drag-move (highlight only). */
    touchDropTargetIno?: number | null;
    focusedFileId?: React.Key | null;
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
    loading,
    isMobile,
    selectionActive,
    touchDropTargetIno,
    focusedFileId,
    swipe,
    onSwipeClose,
    onSwipeDelete
}) => {
    const { t } = useTranslation();
    const scrollRef = React.useRef<HTMLDivElement | null>(null);
    const [dragOverIno, setDragOverIno] = React.useState<number | null>(null);
    const springLoadTimerRef = React.useRef<NodeJS.Timeout | null>(null);
    const lastTapRef = React.useRef<{ id: any, time: number } | null>(null);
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

        e.dataTransfer.setData('application/json', JSON.stringify(inos));
        e.dataTransfer.effectAllowed = 'move';

        // Optional: set a drag image or ghost effect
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
        if (target.kind === 'Directory') {
            e.stopPropagation();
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
    });

    // Internal drags only — OS file drags keep bubbling to the upload zone.
    const isInternalDrag = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('application/json');

    const handleContainerDragOver = (e: React.DragEvent) => {
        if (isInternalDrag(e)) e.preventDefault();
    };

    // Drops on empty space or non-folder rows land in the current directory
    // (folder rows stopPropagation before this fires).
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
            className="ui-list-panel file-list-panel"
            onDragOver={handleContainerDragOver}
            onDrop={handleContainerDrop}
        >
            {/* Header */}
            <div className="file-list-header file-list-grid-header glass ui-list-header">
                {SORT_KEYS.map((key) => (
                    <div
                        key={key}
                        className={`file-list-header-column file-list-header-column-${key}`}
                        onClick={() => onSort(key)}
                        style={{
                            cursor: 'pointer',
                            color: sortConfig.key === key ? 'var(--accent-primary)' : 'inherit',
                            transition: 'color var(--duration-base)'
                        }}
                    >
                        {key.charAt(0).toUpperCase() + key.slice(1)}
                        {sortConfig.key === key && (
                            sortConfig.direction === 'asc' ? <ChevronUp size={12} /> : <ChevronDown size={12} />
                        )}
                    </div>
                ))}
            </div>

            <div
                ref={scrollRef}
                className="ui-list-scroll ui-oscroll"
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
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', gridColumn: '1 / -1' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)' }}>
                                    {createItemKind === 'file' ? (
                                        <FileText size={18} style={{ color: 'var(--accent-primary)' }} />
                                    ) : (
                                        <Folder size={18} style={{ color: 'var(--accent-primary)' }} />
                                    )}
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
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
                                                background: 'var(--bg-elevated)',
                                                border: '1px solid var(--accent-primary)',
                                                borderRadius: 'var(--radius-1)',
                                                color: 'var(--text-primary)',
                                                padding: 'var(--space-1) var(--space-4)',
                                                fontSize: 'var(--text-3)',
                                                // no-outline: the accent border below is this field's focus mark, and it only exists while naming
                                                outline: 'none'
                                            }}
                                        />
                                        <button onClick={() => onConfirmCreateFolder?.()} className="glass" style={{ padding: 'var(--space-2)', borderRadius: 'var(--radius-1)', cursor: 'pointer', color: 'var(--success)' }}>
                                            <Check size={14} />
                                        </button>
                                        <button onClick={() => onCancelCreateFolder?.()} className="glass" style={{ padding: 'var(--space-2)', borderRadius: 'var(--radius-1)', cursor: 'pointer', color: 'var(--danger)' }}>
                                            <X size={14} />
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </motion.div>
                    )}
                    {visibleFiles.map((file) => (
                        <FileListRow
                            key={file.id}
                            file={file}
                            isSelected={selectedIds.has(file.id)}
                            isFocused={focusedFileId === file.id}
                            isDropTarget={dragOverIno === file.id || touchDropTargetIno === file.id}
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
                    ))}
                    {files.length === 0 && !loading && (
                        <div style={{ padding: 'var(--space-12)', textAlign: 'center', color: 'var(--text-muted)' }}>
                            <div style={{ marginBottom: 'var(--space-5)', opacity: 0.3 }}><HardDrive size={48} style={{ margin: '0 auto' }} /></div>
                            {t('explorer.noFiles')}
                        </div>
                    )}
                </AnimatePresence>
                {paddingBottom > 0 && <div aria-hidden style={{ height: `${paddingBottom}px` }} />}
            </div>
            <OverlayScrollbar targetRef={scrollRef} />
        </div>
    );
};

export const FileList = React.memo(FileListInner);
FileList.displayName = 'FileList';

export default FileList;
