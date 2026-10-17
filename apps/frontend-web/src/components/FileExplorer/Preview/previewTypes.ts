import type { Inode } from '../../../types';
import type { MidiHandoff } from '../Viewers/Registry';
import type { RichMetadata } from '../richMetadata';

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
 * What the preview hands every registry viewer; each registry row picks the
 * props its viewer takes from it (`resolveViewerProps`).
 */
export interface PreviewViewerContext {
  actualFileUuid: string;
  actualFilename: string;
  file?: Inode;
  shareToken?: string;
  shareParentUuid?: string;
  midiHandoff?: MidiHandoff;
  setMidiHandoff?: (state: MidiHandoff) => void;
  metadata: {
    name: string;
    size: number;
    mime: string;
    width: number | null;
    height: number | null;
    durationMs: number | null;
    mediaType: string | null;
  };
  isShareMode: boolean;
  setIsDirty: (dirty: boolean) => void;
  /** Makes the viewer's save the preview's; returns the undo (usePreviewText). */
  registerSaveHandler: (handler: () => Promise<boolean>) => () => void;
  richMetadata: RichMetadata | null;
  photoPreviewUrl: string | null;
  photoPreviewPosterUrl: string | null;
  isPreview: boolean;
  onLoadOriginalPreview: () => void;
  loadOriginalRequested: boolean;
  originalSourceUrl: string;
  onOriginalLoadError: () => void;
  deferOriginalLoad: boolean;
}
