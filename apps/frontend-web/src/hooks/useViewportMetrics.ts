import { useEffect, useState } from 'react';

export interface ViewportMetrics {
    width: number;
    height: number;
    offsetTop: number;
    offsetLeft: number;
}

const readViewportMetrics = (): ViewportMetrics => {
    if (typeof window === 'undefined') {
        return {
            width: 0,
            height: 0,
            offsetTop: 0,
            offsetLeft: 0,
        };
    }

    const viewport = window.visualViewport;

    return {
        width: viewport?.width ?? window.innerWidth,
        height: viewport?.height ?? window.innerHeight,
        offsetTop: viewport?.offsetTop ?? 0,
        offsetLeft: viewport?.offsetLeft ?? 0,
    };
};

export const useViewportMetrics = (): ViewportMetrics => {
    const [metrics, setMetrics] = useState<ViewportMetrics>(readViewportMetrics);

    useEffect(() => {
        if (typeof window === 'undefined') return undefined;

        let frame = 0;

        const updateMetrics = () => {
            if (frame) window.cancelAnimationFrame(frame);
            frame = window.requestAnimationFrame(() => {
                setMetrics(readViewportMetrics());
                frame = 0;
            });
        };

        updateMetrics();

        window.addEventListener('resize', updateMetrics);
        window.addEventListener('orientationchange', updateMetrics);
        window.visualViewport?.addEventListener('resize', updateMetrics);
        window.visualViewport?.addEventListener('scroll', updateMetrics);

        return () => {
            if (frame) window.cancelAnimationFrame(frame);
            window.removeEventListener('resize', updateMetrics);
            window.removeEventListener('orientationchange', updateMetrics);
            window.visualViewport?.removeEventListener('resize', updateMetrics);
            window.visualViewport?.removeEventListener('scroll', updateMetrics);
        };
    }, []);

    return metrics;
};
