import { apiUrl, askEarly, routes } from './lib/api';
import { tabFromPath } from './router/tabNames';
import { tabPages } from './tabPages';
import { lazyPart } from './utils/lazyPart';

const signedInPage = lazyPart(() => import('./PrivateAppShell'));

/** The page of the address the app was opened at: one of four, for as long as it is open. */
const pageOf = (pathname: string) => {
    // The page the chat's `view_file` draws a file in, in the browser on the server.
    if (pathname === '/file-view') return lazyPart(() => import('./pages/FileView'));
    // The page the chat's design tools make a design's copy in, to draw it for the model.
    if (pathname === '/design-view') return lazyPart(() => import('./pages/DesignView'));
    if (pathname.startsWith('/share/') || pathname.startsWith('/pages/')) return lazyPart(() => import('./pages/SharedView'));
    return signedInPage;
};

export const Page = pageOf(window.location.pathname);

/**
 * Asks at once for everything the first screen waits for. Drawn from the
 * inside out, each would be asked for only after the one before it came: the
 * shell's code, the settings, who is signed in, the tab's code
 * (performance-2026-12-26.md). Answered when the code is here; a failure is
 * told by whoever needs what failed.
 */
export const startPage = async () => {
    // The answers before the files: the browser asks one server for six
    // things at a time over HTTP/1.1, and the files would take all six.
    askEarly(apiUrl(routes.shellConfig));
    if (Page === signedInPage) askEarly(apiUrl(routes.userInfo));
    const code = [Page.prepare()];
    if (Page === signedInPage) code.push(tabPages[tabFromPath(window.location.pathname)].prepare());
    await Promise.all(code);
};
