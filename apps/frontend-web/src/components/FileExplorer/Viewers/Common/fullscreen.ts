import { useEffect, useState } from 'react';

// Vendor-prefixed Fullscreen API wrappers shared by the media players.

type FullscreenTarget = HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
    mozRequestFullScreen?: () => Promise<void> | void;
    msRequestFullscreen?: () => Promise<void> | void;
};

type FullscreenDocument = Document & {
    webkitFullscreenElement?: Element | null;
    mozFullScreenElement?: Element | null;
    msFullscreenElement?: Element | null;
    webkitExitFullscreen?: () => Promise<void> | void;
    mozCancelFullScreen?: () => Promise<void> | void;
    msExitFullscreen?: () => Promise<void> | void;
};

const FULLSCREEN_CHANGE_EVENTS = [
    'fullscreenchange',
    'webkitfullscreenchange',
    'mozfullscreenchange',
    'MSFullscreenChange',
];

export const getFullscreenElement = (): Element | null => {
    const fullscreenDocument = document as FullscreenDocument;
    return (
        document.fullscreenElement ||
        fullscreenDocument.webkitFullscreenElement ||
        fullscreenDocument.mozFullScreenElement ||
        fullscreenDocument.msFullscreenElement ||
        null
    );
};

export const enterFullscreen = async (element: HTMLElement | null) => {
    const target = element as FullscreenTarget | null;
    if (!target) return;

    if (target.requestFullscreen) {
        await target.requestFullscreen();
    } else if (target.webkitRequestFullscreen) {
        target.webkitRequestFullscreen();
    } else if (target.mozRequestFullScreen) {
        target.mozRequestFullScreen();
    } else if (target.msRequestFullscreen) {
        target.msRequestFullscreen();
    }
};

export const exitFullscreen = async () => {
    const fullscreenDocument = document as FullscreenDocument;

    if (document.exitFullscreen) {
        await document.exitFullscreen();
    } else if (fullscreenDocument.webkitExitFullscreen) {
        fullscreenDocument.webkitExitFullscreen();
    } else if (fullscreenDocument.mozCancelFullScreen) {
        fullscreenDocument.mozCancelFullScreen();
    } else if (fullscreenDocument.msExitFullscreen) {
        fullscreenDocument.msExitFullscreen();
    }
};

/** Enters fullscreen for `element`, or leaves it if `element` already owns it. */
export const toggleFullscreenFor = (element: HTMLElement | null) => {
    if (!element) return;
    if (getFullscreenElement() === element) {
        void exitFullscreen();
        return;
    }
    void enterFullscreen(element);
};

/** True while `element` is the document's fullscreen element. */
export const useIsFullscreen = (element: () => HTMLElement | null) => {
    const [isFullscreen, setIsFullscreen] = useState(false);

    useEffect(() => {
        const update = () => setIsFullscreen(getFullscreenElement() === element());

        update();
        for (const event of FULLSCREEN_CHANGE_EVENTS) {
            document.addEventListener(event, update);
        }
        return () => {
            for (const event of FULLSCREEN_CHANGE_EVENTS) {
                document.removeEventListener(event, update);
            }
        };
        // `element` is a ref reader, stable for the lifetime of the player.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return isFullscreen;
};
