import { useEffect } from 'react';
import {
    getEdgeScrollDelta,
    getVisibleScrollBounds,
    resolveFileScrollElement,
} from './edgeAutoScroll';

/**
 * Keep an internal desktop file drag scrolling while the pointer is held near
 * the visible top or bottom of the explorer. A rAF loop is used because
 * native dragover events can become infrequent when the pointer stops moving.
 */
export function useFileDragAutoScroll(
    fileNavigatorRef: React.RefObject<HTMLElement | null>,
    fallbackScrollRef: React.RefObject<HTMLElement | null>,
) {
    useEffect(() => {
        const fileNavigator = fileNavigatorRef.current;
        if (!fileNavigator) return undefined;

        let active = false;
        let pointerX = 0;
        let pointerY = 0;
        let scrollFrame: number | null = null;

        const stop = () => {
            active = false;
            if (scrollFrame !== null) {
                window.cancelAnimationFrame(scrollFrame);
                scrollFrame = null;
            }
        };

        const scrollLoop = () => {
            scrollFrame = null;
            if (!active) return;

            const scroller = resolveFileScrollElement(fileNavigator, fallbackScrollRef.current);
            if (scroller) {
                const bounds = getVisibleScrollBounds(scroller);
                // Do not scroll the file pane while targeting an adjacent
                // details sidebar. Breadcrumbs remain eligible above the pane.
                if (bounds && pointerX >= bounds.left && pointerX <= bounds.right) {
                    scroller.scrollTop += getEdgeScrollDelta(bounds, pointerY);
                }
            }

            scrollFrame = window.requestAnimationFrame(scrollLoop);
        };

        const onDragStart = (event: DragEvent) => {
            const origin = event.target instanceof Element ? event.target : null;
            const tile = origin?.closest<HTMLElement>('[data-file-id]') ?? null;
            if (!tile || !fileNavigator.contains(tile)) return;

            active = true;
            pointerX = event.clientX;
            pointerY = event.clientY;
            if (scrollFrame === null) {
                scrollFrame = window.requestAnimationFrame(scrollLoop);
            }
        };

        const onDragOver = (event: DragEvent) => {
            if (!active) return;
            pointerX = event.clientX;
            pointerY = event.clientY;
        };

        fileNavigator.addEventListener('dragstart', onDragStart);
        document.addEventListener('dragover', onDragOver, true);
        document.addEventListener('dragend', stop, true);
        document.addEventListener('drop', stop, true);
        window.addEventListener('blur', stop);

        return () => {
            stop();
            fileNavigator.removeEventListener('dragstart', onDragStart);
            document.removeEventListener('dragover', onDragOver, true);
            document.removeEventListener('dragend', stop, true);
            document.removeEventListener('drop', stop, true);
            window.removeEventListener('blur', stop);
        };
    }, [fallbackScrollRef, fileNavigatorRef]);
}

export default useFileDragAutoScroll;
