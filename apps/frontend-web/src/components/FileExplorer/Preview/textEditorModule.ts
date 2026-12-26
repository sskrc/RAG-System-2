import { withViewerWords } from '../../../i18n';

/** The text editor's code (and Monaco's) and its words: the one import `PreviewTextEditor` waits for. */
export const loadTextEditor = () => withViewerWords(() => import('../Viewers/Code/TextEditor'));

let preloaded = false;

/**
 * Starts loading the text editor before a file needs it, once per page: the
 * module graph is the slowest part of the first open (hundreds of requests
 * on the dev server, one large bundle in a build), and it used to start only
 * after the file's head and text were read (editor-open-speed-2026-12-15.md S2).
 * A failed load is tried again by the next open.
 */
export const preloadTextEditor = () => {
    if (preloaded) return;
    preloaded = true;
    loadTextEditor().catch(() => {
        preloaded = false;
    });
};

/** `preloadTextEditor` when the page has nothing else to do; returns the cancel. */
export const preloadTextEditorWhenIdle = (): (() => void) => {
    if (preloaded) return () => undefined;
    if (typeof window.requestIdleCallback === 'function') {
        const handle = window.requestIdleCallback(preloadTextEditor, { timeout: 5_000 });
        return () => window.cancelIdleCallback(handle);
    }
    const timer = window.setTimeout(preloadTextEditor, 1_000);
    return () => window.clearTimeout(timer);
};
