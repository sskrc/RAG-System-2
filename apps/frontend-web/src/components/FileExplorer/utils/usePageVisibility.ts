import { useEffect, useRef, useState } from 'react';

/**
 * Whether the page is shown, and how many times it came back (the tab shown
 * again, a page restored from the back-forward cache), counted on the next
 * frame; a hidden page drops a resume still waiting.
 */
export const usePageVisibility = () => {
    const [visible, setVisible] = useState(() => (typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'));
    const [resumes, setResumes] = useState(0);
    const frameRef = useRef<number | null>(null);

    useEffect(() => {
        const cancel = () => {
            if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
            frameRef.current = null;
        };
        const schedule = () => {
            if (frameRef.current !== null) return;
            frameRef.current = window.requestAnimationFrame(() => {
                frameRef.current = null;
                setResumes((count) => count + 1);
            });
        };
        const onVisibilityChange = () => {
            const shown = document.visibilityState !== 'hidden';
            setVisible(shown);
            if (shown) schedule();
            else cancel();
        };
        const onPageShow = () => {
            setVisible(true);
            schedule();
        };
        const onPageHide = () => {
            setVisible(false);
            cancel();
        };
        document.addEventListener('visibilitychange', onVisibilityChange);
        window.addEventListener('pageshow', onPageShow);
        window.addEventListener('pagehide', onPageHide);
        return () => {
            cancel();
            document.removeEventListener('visibilitychange', onVisibilityChange);
            window.removeEventListener('pageshow', onPageShow);
            window.removeEventListener('pagehide', onPageHide);
        };
    }, []);

    return { visible, resumes };
};
