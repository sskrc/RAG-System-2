import { useEffect, useRef, useState } from 'react';
import type { Inode } from '../../../types';
import useEventCallback from '@rag-system/ui-kit/hooks/useEventCallback';
import type { TouchDragTarget } from './useTouchMultiSelect';
import type { TouchDragGhostState } from '../Components/TouchDragGhost';

/** Where a touch drag would drop: a folder tile, or a breadcrumb. */
export interface TouchDropTarget {
    ino: number;
    kind: 'tile' | 'crumb';
    name: string;
}

interface TouchDragMoveOptions {
    /** The listing as shown, to find the tile under the finger. */
    files: () => Inode[];
    /** The selection, carried along when the drag starts on a tile in selection mode. */
    selection: () => Inode[];
    selecting: () => boolean;
    currentIno: () => number;
    crumbs: () => { id: number; name: string }[];
    /** A drag starting cancels a pending single-click activation. */
    onDragStart: () => void;
    move: (inos: number[], destination: number) => Promise<unknown>;
    /** Spring-loading: a folder (or breadcrumb) held under the finger opens. */
    open: (target: TouchDropTarget) => void;
}

const SPRING_OPEN_MS = 600;
/** After a spring-loaded open, the finger has to move this far before tiles become targets again. */
const HOLD_RADIUS_PX = 16;

/**
 * Moving files by dragging them with a finger (the touch side of row
 * drag-and-drop): the ghost under the finger, the folder it would drop
 * into, and spring-loading into folders on the way. The callbacks are the
 * drag half of useTouchMultiSelect's options.
 */
export const useTouchDragMove = (options: TouchDragMoveOptions) => {
    const [ghost, setGhost] = useState<TouchDragGhostState | null>(null);
    const [dropTargetIno, setDropTargetIno] = useState<number | null>(null);
    const ghostRef = useRef<HTMLDivElement>(null);
    const payloadRef = useRef<Inode[]>([]);
    const dropTargetRef = useRef<TouchDropTarget | null>(null);
    const springTimerRef = useRef<number | null>(null);
    const positionRef = useRef({ x: 0, y: 0 });
    // Set when spring-loading navigates mid-drag: the drag stays dormant (no
    // tile targets) until the finger moves away from where it was holding, so
    // releasing right after entering a folder drops into that folder instead
    // of whatever tile happens to sit under the finger in the new listing.
    const holdRef = useRef<{ x: number; y: number } | null>(null);

    const clearSpringTimer = () => {
        if (springTimerRef.current !== null) window.clearTimeout(springTimerRef.current);
        springTimerRef.current = null;
    };
    useEffect(() => clearSpringTimer, []);

    const resolveTarget = (target: TouchDragTarget): TouchDropTarget | null => {
        const payloadIds = new Set(payloadRef.current.map((file) => file.id));
        if (target.fileId != null && !payloadIds.has(target.fileId)) {
            const file = options.files().find((candidate) => candidate.id === target.fileId);
            if (file && file.kind === 'Directory') return { ino: file.id, kind: 'tile', name: file.name };
        }
        if (target.dropIno != null && !payloadIds.has(target.dropIno) && target.dropIno !== options.currentIno()) {
            const crumb = options.crumbs().find((entry) => entry.id === target.dropIno);
            if (crumb) return { ino: crumb.id, kind: 'crumb', name: crumb.name };
        }
        return null;
    };

    const onDragStart = useEventCallback((fileId: number, x: number, y: number): boolean => {
        const file = options.files().find((candidate) => candidate.id === fileId);
        if (!file) return false;
        options.onDragStart();
        const selected = options.selection();
        const payload = options.selecting() && selected.length > 0
            ? (selected.some((candidate) => candidate.id === fileId) ? selected : [...selected, file])
            : [file];
        payloadRef.current = payload;
        dropTargetRef.current = null;
        setDropTargetIno(null);
        setGhost({ count: payload.length, label: payload[0]?.name ?? '', x, y });
        return true;
    });

    const onDragMove = useEventCallback((x: number, y: number, target: TouchDragTarget) => {
        positionRef.current = { x, y };
        // The ghost follows by its transform alone; drawing it again per move would be a render per frame.
        if (ghostRef.current) ghostRef.current.style.transform = `translate(${x}px, ${y}px)`;

        const hold = holdRef.current;
        if (hold) {
            if (Math.hypot(x - hold.x, y - hold.y) < HOLD_RADIUS_PX) return;
            holdRef.current = null;
        }

        const next = resolveTarget(target);
        if ((dropTargetRef.current?.ino ?? null) === (next?.ino ?? null)) return;
        dropTargetRef.current = next;
        setDropTargetIno(next?.ino ?? null);
        clearSpringTimer();
        if (!next) return;
        // Spring-loading: keep hovering a folder (or breadcrumb) to open it,
        // so the drag can continue into other directories.
        springTimerRef.current = window.setTimeout(() => {
            springTimerRef.current = null;
            dropTargetRef.current = null;
            setDropTargetIno(null);
            holdRef.current = { ...positionRef.current };
            options.open(next);
        }, SPRING_OPEN_MS);
    });

    const onDragEnd = useEventCallback((target: TouchDragTarget, cancelled: boolean) => {
        clearSpringTimer();
        const payload = payloadRef.current;
        const dormant = holdRef.current !== null;
        holdRef.current = null;
        payloadRef.current = [];
        dropTargetRef.current = null;
        setGhost(null);
        setDropTargetIno(null);
        if (cancelled || payload.length === 0) return;

        // The target under the finger, or the folder now shown: releasing
        // after spring-loading into a folder drops the items there. A drop
        // into the folder they are already in does nothing.
        let destination: number | null = null;
        const explicit = dormant ? null : resolveTarget(target);
        if (explicit) {
            destination = explicit.ino;
        } else {
            const current = options.currentIno();
            const movable = payload.some((file) => file.parent_id !== current) && !payload.some((file) => file.id === current);
            if (movable) destination = current;
        }
        if (destination == null) return;
        navigator.vibrate?.(30);
        const into = destination;
        void options.move(payload.map((file) => file.id).filter((id) => id !== into), into);
    });

    return { ghost, ghostRef, dropTargetIno, onDragStart, onDragMove, onDragEnd };
};
