// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { attachCanvasGestures, wheelZoomFactor, type CanvasGestureHandlers } from '../canvasGestures';

// architecture-review-stage-hooks-2026-10-18.md: the input layer every 2D
// viewer shares. jsdom has no PointerEvent, so MouseEvents with a pointerId
// stand in for them.
const pointer = (type: string, id: number, x: number, y: number, pointerType = 'touch') => {
    const event = new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true });
    Object.assign(event, { pointerId: id, pointerType });
    return event;
};

const setup = (handlers: CanvasGestureHandlers) => {
    const element = document.createElement('div');
    element.getBoundingClientRect = () => ({ left: 10, top: 20, right: 410, bottom: 320, width: 400, height: 300, x: 10, y: 20, toJSON: () => ({}) });
    element.setPointerCapture = () => {};
    const detach = attachCanvasGestures(element, () => handlers);
    return { element, detach };
};

describe('attachCanvasGestures', () => {
    it('reports a one-finger drag as a pan, in element coordinates', () => {
        const onPan = vi.fn();
        const { element } = setup({ onPan });
        element.dispatchEvent(pointer('pointerdown', 1, 110, 120));
        element.dispatchEvent(pointer('pointermove', 1, 130, 125));
        expect(onPan).toHaveBeenCalledWith(20, 5, [120, 105], expect.anything());
    });

    it('reports two fingers spreading as a pinch around their midpoint', () => {
        const onPinch = vi.fn();
        const onPan = vi.fn();
        const { element } = setup({ onPinch, onPan });
        element.dispatchEvent(pointer('pointerdown', 1, 110, 120));
        element.dispatchEvent(pointer('pointerdown', 2, 210, 120));
        element.dispatchEvent(pointer('pointermove', 2, 310, 120));
        const [factor, center, dx, dy] = onPinch.mock.calls[0];
        expect(factor).toBeCloseTo(2);
        expect(center).toEqual([200, 100]);
        expect([dx, dy]).toEqual([50, 0]);
        expect(onPan).not.toHaveBeenCalled();
    });

    it('tells a click from a drag', () => {
        const onClick = vi.fn();
        const { element } = setup({ onClick });
        element.dispatchEvent(pointer('pointerdown', 1, 110, 120, 'mouse'));
        element.dispatchEvent(pointer('pointerup', 1, 111, 121, 'mouse'));
        expect(onClick).toHaveBeenCalledWith([100, 100], expect.anything());
        element.dispatchEvent(pointer('pointerdown', 1, 110, 120, 'mouse'));
        element.dispatchEvent(pointer('pointermove', 1, 150, 120, 'mouse'));
        element.dispatchEvent(pointer('pointerup', 1, 150, 120, 'mouse'));
        expect(onClick).toHaveBeenCalledTimes(1);
    });

    it('takes the wheel only when the viewer handles it', () => {
        const onWheel = vi.fn();
        const { element } = setup({ onWheel });
        const wheel = new WheelEvent('wheel', { deltaY: -100, clientX: 60, clientY: 70, cancelable: true });
        element.dispatchEvent(wheel);
        expect(wheel.defaultPrevented).toBe(true);
        expect(onWheel.mock.calls[0][0]).toBeGreaterThan(1);
        expect(onWheel.mock.calls[0][1]).toEqual([50, 50]);
        const bare = setup({});
        const passThrough = new WheelEvent('wheel', { deltaY: -100, cancelable: true });
        bare.element.dispatchEvent(passThrough);
        expect(passThrough.defaultPrevented).toBe(false);
    });

    it('gives a trackpad pinch (ctrl+wheel) more travel than a wheel step', () => {
        const step = wheelZoomFactor(new WheelEvent('wheel', { deltaY: -10 }));
        const pinch = wheelZoomFactor(new WheelEvent('wheel', { deltaY: -10, ctrlKey: true }));
        expect(pinch).toBeGreaterThan(step);
    });

    it('reports hover with no button down, and leaving', () => {
        const onHover = vi.fn();
        const { element, detach } = setup({ onHover });
        element.dispatchEvent(pointer('pointermove', 1, 30, 40, 'mouse'));
        element.dispatchEvent(pointer('pointerleave', 1, 0, 0, 'mouse'));
        expect(onHover.mock.calls.map((call) => call[0])).toEqual([[20, 20], null]);
        detach();
        element.dispatchEvent(pointer('pointermove', 1, 30, 40, 'mouse'));
        expect(onHover).toHaveBeenCalledTimes(2);
    });
});
