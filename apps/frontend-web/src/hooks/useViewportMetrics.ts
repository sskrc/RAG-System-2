import { useSyncExternalStore } from 'react';

export interface ViewportMetrics {
    width: number;
    height: number;
    offsetTop: number;
    offsetLeft: number;
}

const readViewportMetrics = (): ViewportMetrics => {
    if (typeof window === 'undefined') return { width: 0, height: 0, offsetTop: 0, offsetLeft: 0 };
    const viewport = window.visualViewport;
    return {
        width: viewport?.width ?? window.innerWidth,
        height: viewport?.height ?? window.innerHeight,
        offsetTop: viewport?.offsetTop ?? 0,
        offsetLeft: viewport?.offsetLeft ?? 0,
    };
};

let current = readViewportMetrics();
const subscribers = new Set<() => void>();

const writeCssVariables = (metrics: ViewportMetrics) => {
    const style = document.documentElement.style;
    style.setProperty('--app-viewport-height', `${metrics.height}px`);
    style.setProperty('--app-viewport-width', `${metrics.width}px`);
    style.setProperty('--app-viewport-top', `${metrics.offsetTop}px`);
    style.setProperty('--app-viewport-left', `${metrics.offsetLeft}px`);
};

/**
 * Follow the visible viewport (the on-screen keyboard, pinch zoom) for the
 * whole app: one set of listeners writes the `--app-viewport-*` variables and
 * the store `useViewportMetrics` reads (architecture-review-ui-shell-2026-10-18.md).
 * The signed-in shell wrote the variables and the hook kept its own
 * listeners, and a share link, which has no signed-in shell, sized itself
 * from the variables' initial values. The app mounts this once; it returns
 * the undo.
 */
export const followViewport = (): (() => void) => {
    let frame = 0;
    const update = () => {
        if (frame) window.cancelAnimationFrame(frame);
        frame = window.requestAnimationFrame(() => {
            frame = 0;
            current = readViewportMetrics();
            writeCssVariables(current);
            subscribers.forEach((notify) => notify());
        });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    return () => {
        if (frame) window.cancelAnimationFrame(frame);
        window.removeEventListener('resize', update);
        window.removeEventListener('orientationchange', update);
        window.visualViewport?.removeEventListener('resize', update);
        window.visualViewport?.removeEventListener('scroll', update);
        for (const name of ['height', 'width', 'top', 'left']) {
            document.documentElement.style.removeProperty(`--app-viewport-${name}`);
        }
    };
};

const subscribe = (notify: () => void) => {
    subscribers.add(notify);
    return () => {
        subscribers.delete(notify);
    };
};

/** The visible viewport's size and offset, as `followViewport` last read it. */
export const useViewportMetrics = (): ViewportMetrics => useSyncExternalStore(subscribe, () => current);
