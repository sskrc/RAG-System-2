import { withViewerWords } from '../../i18n';
import { lazyPart } from '../../utils/lazyPart';
import { whenIdle } from '../../utils/whenIdle';

/** The file viewer with its words. `LazyPreviewOverlay` draws it; a page that is about to open files reads it ahead. */
export const previewPart = lazyPart(() => withViewerWords(() => import('./FullPreviewOverlay')));

/**
 * Reads the file viewer once the page has nothing better to do: the first
 * file then opens without waiting for it. Returns the cancel.
 */
export const preparePreviewWhenIdle = (): (() => void) => whenIdle(() => void previewPart.prepare());
