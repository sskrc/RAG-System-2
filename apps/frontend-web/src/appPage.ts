import type { ComponentType } from 'react';

/** The page of the address the app was opened at: one of four, for as long as it is open. */
const pageOf = (pathname: string) => {
    // The page the chat's `view_file` draws a file in, in the browser on the server.
    if (pathname === '/file-view') return () => import('./pages/FileView');
    // The page the chat's design tools make a design's copy in, to draw it for the model.
    if (pathname === '/design-view') return () => import('./pages/DesignView');
    if (pathname.startsWith('/share/') || pathname.startsWith('/pages/')) return () => import('./pages/SharedView');
    return () => import('./PrivateAppShell');
};

export const loadPage: () => Promise<{ default: ComponentType }> = pageOf(window.location.pathname);
