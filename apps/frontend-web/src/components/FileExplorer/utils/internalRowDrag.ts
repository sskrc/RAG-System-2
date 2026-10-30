/**
 * The row drag that started in this document, kept in memory.
 *
 * A DataTransfer says nothing about where its drag began: a page in another
 * window, or a sandboxed frame, can put 'application/json' with any numbers on
 * its own drag, and the explorer would have moved those inodes as if they were
 * rows (security-review-fixes-2026-10-12.md SE-49). So a drop moves rows only while a
 * row's dragstart in this document is on record, and the inode list comes from
 * that record, not from the payload.
 *
 * The record ends with the drag. `dragend` is the usual sign, but it goes to the
 * element the drag began on: a row that was drawn again, or taken out of the
 * list, while it was dragged never gets one (a refresh, a folder opened by the
 * hover). So the first pointer activity that is not a drag also ends it:
 * while a drag runs the browser sends no pointer events, a press that follows
 * is a new action, and a move with no button down is the pointer coming back
 * after the drag. A drop in this document is cleared by its own handler.
 */

interface RowDrag {
    inos: number[];
    /** What dragstart put in 'application/json'; the drop's payload must still equal it. */
    json: string;
}

let current: RowDrag | null = null;
let listening = false;

const clear = () => {
    current = null;
};

const clearWhenNoButtonIsDown = (event: Event) => {
    if ((event as PointerEvent).buttons === 0) clear();
};

const listen = () => {
    if (listening || typeof window === 'undefined') return;
    listening = true;
    // Capture phase on window runs before the React handlers. dragstart: any
    // new drag drops the old record before a row (if it is one) writes its own.
    window.addEventListener('dragstart', clear, true);
    window.addEventListener('dragend', clear, true);
    // The drop handlers still need the record, so it goes after they ran.
    window.addEventListener('drop', () => setTimeout(clear, 0), true);
    window.addEventListener('blur', clear);
    // A drag whose source went away never sends dragend (above). The button is
    // held for the whole drag, so a move with none down, or any press, is after it.
    window.addEventListener('pointerdown', clear, true);
    window.addEventListener('pointermove', clearWhenNoButtonIsDown, true);
};

/** Call from a row's dragstart, with the same inode list that goes into the payload. */
export const beginRowDrag = (inos: number[], dataTransfer: DataTransfer) => {
    listen();
    const json = JSON.stringify(inos);
    dataTransfer.setData('application/json', json);
    current = { inos: [...inos], json };
};

/** True while a row drag of this document is under way and the drag carries its payload. */
export const isRowDragOnRecord = (dataTransfer: DataTransfer) =>
    current !== null && Array.from(dataTransfer.types).includes('application/json');

/** The dragged inodes, for a drop; empty unless the drop is that recorded row drag. */
export const draggedRowInos = (dataTransfer: DataTransfer): number[] => {
    if (!current || !isRowDragOnRecord(dataTransfer)) return [];
    try {
        if (dataTransfer.getData('application/json') !== current.json) return [];
    } catch {
        return [];
    }
    return [...current.inos];
};

/** Tests only. */
export const resetRowDragForTest = clear;
