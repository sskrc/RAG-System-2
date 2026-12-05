import { useCallback, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';

// Pan and zoom for one piece of DOM content of a known size: drag moves it,
// the wheel zooms at the pointer, the arrow keys and +/-/0 (through `onKeyDown`, which the
// stage element takes) do the same from the keyboard. The transform is written to the element directly (not through
// React state) so dragging does not re-render the content every frame.

interface View { k: number; x: number; y: number }

const MIN_K = 0.05;
const MAX_K = 4;
const FIT_MARGIN = 24;
const KEY_STEP = 60;

export function usePanZoom(size: { w: number; h: number }) {
    const stageRef = useRef<HTMLDivElement | null>(null);
    const contentRef = useRef<HTMLDivElement | null>(null);
    const view = useRef<View>({ k: 1, x: 0, y: 0 });

    const apply = useCallback(() => {
        const { k, x, y } = view.current;
        if (contentRef.current) contentRef.current.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
    }, []);

    const fit = useCallback(() => {
        const stage = stageRef.current;
        if (!stage || size.w <= 0 || size.h <= 0) return;
        const sw = stage.clientWidth;
        const sh = stage.clientHeight;
        const k = Math.min(MAX_K, Math.max(MIN_K, Math.min((sw - FIT_MARGIN * 2) / size.w, (sh - FIT_MARGIN * 2) / size.h, 1.5)));
        view.current = { k, x: (sw - size.w * k) / 2, y: (sh - size.h * k) / 2 };
        apply();
    }, [size.w, size.h, apply]);

    const zoomBy = useCallback((factor: number, cx?: number, cy?: number) => {
        const stage = stageRef.current;
        if (!stage) return;
        const v = view.current;
        const px = cx ?? stage.clientWidth / 2;
        const py = cy ?? stage.clientHeight / 2;
        const k = Math.min(MAX_K, Math.max(MIN_K, v.k * factor));
        const ratio = k / v.k;
        view.current = { k, x: px - (px - v.x) * ratio, y: py - (py - v.y) * ratio };
        apply();
    }, [apply]);

    useEffect(() => {
        fit();
    }, [fit]);

    useEffect(() => {
        const stage = stageRef.current;
        if (!stage) return undefined;
        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            const r = stage.getBoundingClientRect();
            zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
        };
        let drag: { id: number; x: number; y: number } | null = null;
        const onDown = (e: PointerEvent) => {
            if (e.button !== 0 || (e.target as Element).closest('button, a')) return;
            drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
            stage.setPointerCapture(e.pointerId);
        };
        const onMove = (e: PointerEvent) => {
            if (!drag || drag.id !== e.pointerId) return;
            view.current.x += e.clientX - drag.x;
            view.current.y += e.clientY - drag.y;
            drag.x = e.clientX;
            drag.y = e.clientY;
            apply();
        };
        const onUp = (e: PointerEvent) => {
            if (drag?.id === e.pointerId) drag = null;
        };
        stage.addEventListener('wheel', onWheel, { passive: false });
        stage.addEventListener('pointerdown', onDown);
        stage.addEventListener('pointermove', onMove);
        stage.addEventListener('pointerup', onUp);
        stage.addEventListener('pointercancel', onUp);
        return () => {
            stage.removeEventListener('wheel', onWheel);
            stage.removeEventListener('pointerdown', onDown);
            stage.removeEventListener('pointermove', onMove);
            stage.removeEventListener('pointerup', onUp);
            stage.removeEventListener('pointercancel', onUp);
        };
    }, [apply, fit, zoomBy]);

    const onKeyDown = useCallback((e: ReactKeyboardEvent) => {
        const moves: Record<string, [number, number]> = { ArrowLeft: [KEY_STEP, 0], ArrowRight: [-KEY_STEP, 0], ArrowUp: [0, KEY_STEP], ArrowDown: [0, -KEY_STEP] };
        if (e.key in moves) {
            view.current.x += moves[e.key][0];
            view.current.y += moves[e.key][1];
            apply();
        } else if (e.key === '+' || e.key === '=') zoomBy(1.2);
        else if (e.key === '-') zoomBy(1 / 1.2);
        else if (e.key === '0') fit();
        else return;
        e.preventDefault();
    }, [apply, fit, zoomBy]);

    return { stageRef, contentRef, fit, zoomBy, onKeyDown };
}
