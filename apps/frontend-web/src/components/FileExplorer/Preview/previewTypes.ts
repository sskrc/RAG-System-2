import type { Inode } from '../../../types';
import type { MidiHandoff } from '../Viewers/Registry';

/**
 * What the file preview reads about a file besides its bytes. Shared by the
 * overlay and the hooks it is built from.
 */

export interface PreviewRichStream {
  codec_type?: string;
  width?: unknown;
  height?: unknown;
  avg_frame_rate?: unknown;
  r_frame_rate?: unknown;
  codec_long_name?: unknown;
  codec_name?: unknown;
  pix_fmt?: unknown;
  tags?: Record<string, unknown>;
  [key: string]: unknown;
}

/** `GET files/:uuid/metadata/rich`: the media probe, the archive type, the MIME. */
export interface PreviewRichMetadata {
  archive_type?: string | null;
  mime?: string | null;
  mime_type?: string | null;
  size?: number | null;
  format?: {
    tags?: Record<string, unknown>;
    duration?: unknown;
    size?: unknown;
    format_name?: unknown;
    [key: string]: unknown;
  };
  tags?: Record<string, unknown>;
  streams?: PreviewRichStream[];
  [key: string]: unknown;
}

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
  shareSubPath?: string;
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
  richMetadata: PreviewRichMetadata | null;
  photoPreviewUrl: string | null;
  photoPreviewPosterUrl: string | null;
  isPreview: boolean;
  onLoadOriginalPreview: () => void;
  loadOriginalRequested: boolean;
  originalSourceUrl: string;
  onOriginalLoadError: () => void;
  deferOriginalLoad: boolean;
}
