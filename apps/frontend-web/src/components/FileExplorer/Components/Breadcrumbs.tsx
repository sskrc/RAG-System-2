import React from 'react';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isInternalDrag, isOsFileDrag, readDroppedEntries } from '../utils/droppedFiles';
import { draggedRowInos } from '../utils/internalRowDrag';
import styles from './Breadcrumbs.module.css';

/** A folder's id: its inode number, or on a shared page its uuid. */
export type CrumbId = number | string;

interface BreadcrumbsProps<Id extends CrumbId> {
    pathStack: { id: Id; name: string }[];
    onNavigate: (id: Id, name: string) => void;
    onDropToFolder?: (inos: number[], targetIno: Id) => void;
    /** Crumb currently hovered by a touch drag-move (highlight only). */
    touchDropTargetIno?: number | null;
    /**
     * Files from the OS dropped on a crumb: upload them into that folder, as
     * on a folder's name in the list. Without this, a crumb leaves them to
     * the page's drop zone and does not light up for them.
     */
    onUploadToFolder?: (entries: FileSystemEntry[], folder: { id: Id; name: string }) => void;
    /** The crumb OS files would now go into, or null: the page's overlay names it. */
    onUploadTargetChange?: (folder: { id: Id; name: string } | null) => void;
}

/**
 * The path, each folder of it a drop target.
 *
 * A row moved onto a crumb goes into that folder, and so do OS files dropped
 * on it; holding either there opens the folder. A crumb used to light up for
 * OS files, yet a drop went into the open folder: the outline and the
 * destination disagreed (explorer-upload-drop-target-2026-12-16.md). Unlike a
 * folder row, a crumb opens for OS files too: it is small and far from the
 * list, so nobody rests on it by accident.
 */
const Breadcrumbs = <Id extends CrumbId>({ pathStack, onNavigate, onDropToFolder, touchDropTargetIno, onUploadToFolder, onUploadTargetChange }: BreadcrumbsProps<Id>) => {
    const { t } = useTranslation();
    const [dragOverIno, setDragOverIno] = React.useState<Id | null>(null);
    const springLoadTimerRef = React.useRef<NodeJS.Timeout | null>(null);
    const scrollContainerRef = React.useRef<HTMLDivElement | null>(null);

    React.useLayoutEffect(() => {
        const container = scrollContainerRef.current;
        if (!container) return;
        // 深い階層へ移動したときは、現在位置である末尾のパンくずを表示する。
        container.scrollLeft = container.scrollWidth;
    }, [pathStack]);

    const cancelSpringLoad = () => {
        if (springLoadTimerRef.current) {
            clearTimeout(springLoadTimerRef.current);
            springLoadTimerRef.current = null;
        }
    };

    const clearTarget = () => {
        setDragOverIno(null);
        cancelSpringLoad();
        onUploadTargetChange?.(null);
    };

    const handleDragOver = (e: React.DragEvent, p: { id: Id; name: string }) => {
        const move = isInternalDrag(e.dataTransfer);
        const upload = !move && Boolean(onUploadToFolder) && isOsFileDrag(e.dataTransfer);
        if (!move && !upload) {
            if (dragOverIno === p.id) clearTarget();
            return;
        }
        e.preventDefault();
        if (dragOverIno === p.id) return;
        setDragOverIno(p.id);
        cancelSpringLoad();
        onUploadTargetChange?.(upload ? p : null);
        // Spring-loading: navigate after a short hover, OS files included
        // (the user wants to go up the path with them, 2026-12-16).
        springLoadTimerRef.current = setTimeout(() => {
            onNavigate(p.id, p.name);
            setDragOverIno(null);
        }, 600);
    };

    const handleDragLeave = (e: React.DragEvent) => {
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
        clearTarget();
    };

    const handleDrop = (e: React.DragEvent, p: { id: Id; name: string }) => {
        e.preventDefault();
        clearTarget();

        if (isOsFileDrag(e.dataTransfer) && !isInternalDrag(e.dataTransfer)) {
            if (!onUploadToFolder) return;
            e.stopPropagation();
            // The items are gone once this handler returns; read them now.
            onUploadToFolder(readDroppedEntries(e.dataTransfer), p);
            return;
        }
        // Only a row drag that started in this document moves anything (SE-49).
        const inos = draggedRowInos(e.dataTransfer).filter((id) => id !== p.id);
        if (onDropToFolder && inos.length > 0) onDropToFolder(inos, p.id);
    };

    return (
        <div
            ref={scrollContainerRef}
            className={`scrollbar-hidden ${styles.trail}`}
            aria-label={t('explorer.breadcrumbs')}
        >
            {pathStack.map((p, i) => (
                <React.Fragment key={p.id}>
                    <button
                        type="button"
                        title={p.name === 'Root' ? t('explorer.root') : p.name}
                        aria-current={i === pathStack.length - 1 ? 'location' : undefined}
                        data-touch-drop-ino={p.id}
                        onClick={() => onNavigate(p.id, p.name)}
                        onDragOver={(e) => handleDragOver(e, p)}
                        onDragLeave={handleDragLeave}
                        onDrop={(e) => handleDrop(e, p)}
                        className={`ui-plain-button ui-text-ellipsis explorer-crumb ${styles.crumb} ${(i === pathStack.length - 1) ? styles.crumbCurrent : styles.crumbAncestor} ${((dragOverIno === p.id || touchDropTargetIno === p.id)) ? styles.crumbDropTarget : styles.crumbDropIdle}`}
                    >
                        {p.name === 'Root' ? t('explorer.root') : p.name}
                    </button>
                    {i < pathStack.length - 1 && <ChevronRight size={12} className={styles.crumbSeparator} />}
                </React.Fragment>
            ))}
        </div>
    );
};

export default Breadcrumbs;
