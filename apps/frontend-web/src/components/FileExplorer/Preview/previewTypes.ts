import type { Inode } from '../../../types';

/**
 * What the file preview reads about a file besides its bytes. Shared by the
 * overlay and the hooks it is built from.
 */

/** What the text editor says about a change: who made it, and whether the text now differs from what is saved. */
export type TextEditorChangeMeta = {
  source?: 'local' | 'remote' | 'initial' | 'reset';
  isDirty?: boolean;
  savedContent?: string;
};

/**
 * What a registry row may read to give its viewer the props beyond the
 * common ones (`defineViewer`): the file's row and size, whether it is shown
 * through a share, and the save hooks of a viewer that edits.
 */
export interface PreviewViewerContext {
  actualFileUuid: string;
  actualFilename: string;
  file?: Inode;
  shareToken?: string;
  shareParentUuid?: string;
  fileSizeBytes: number;
  isShareMode: boolean;
  setIsDirty: (dirty: boolean) => void;
  /** Makes the viewer's save the preview's; returns the undo (usePreviewText). */
  registerSaveHandler: (handler: () => Promise<boolean>) => () => void;
}
