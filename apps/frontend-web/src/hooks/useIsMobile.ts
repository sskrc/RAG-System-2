import { useState, useEffect } from 'react';

/**
 * A hook to detect if the current viewport is "mobile" based on a width breakpoint.
 * It automatically updates when the window is resized.
 * 
 * @param breakpoint The width breakpoint in pixels (default: 768)
 * @returns boolean indicating if the viewport is mobile
 */
export const useIsMobile = (breakpoint: number = 768): boolean => {
    const [isMobile, setIsMobile] = useState<boolean>(
        typeof window !== 'undefined' ? window.innerWidth <= breakpoint : false
    );

    useEffect(() => {
        if (typeof window === 'undefined') return;

        const handleResize = () => {
            setIsMobile(window.innerWidth <= breakpoint);
        };

        window.addEventListener('resize', handleResize);

        // Initial check in case it changed between SSR and mounting
        handleResize();

        return () => window.removeEventListener('resize', handleResize);
    }, [breakpoint]);

    return isMobile;
};
