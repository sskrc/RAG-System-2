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
/**
 * Where in a file the preview opens it (chat-answer-sources-2026-11-24.md):
 * a line of a text (1-based), a page of a PDF (1-based), a second of a
 * recording. A viewer that has no such place opens the file as it always does.
 */
export interface PreviewOpenAt {
  line?: number;
  page?: number;
  seconds?: number;
  /**
   * Which way to look, for a viewer that turns its subject (`front`, `top`,
   * `bottom`, …): what the chat's `view_file` asks
   * (chat-view-file-as-image-2026-12-01.md). A viewer that does not turn
   * leaves it.
   */
  view?: string;
  /**
   * A sound handed over by a smaller player that was playing it (the chat's, chat-mini-player-seamless-2026-12-15.md):
   * the viewer goes on from `seconds`, playing if it was, and gives the place back when it closes.
   */
  handoff?: PlaybackHandoff;
}

/** Where a smaller player was in a sound, and what it is told back when the viewer closes. */
export interface PlaybackHandoff {
  playing: boolean;
  onLeave?: (at: { seconds: number; playing: boolean }) => void;
}

export interface PreviewViewerContext {
  actualFileUuid: string;
  actualFilename: string;
  file?: Inode;
  shareToken?: string;
  shareParentUuid?: string;
  fileSizeBytes: number;
  isShareMode: boolean;
  /** Nothing is written back: a shared file, or a file outside the explorer (`DetachedFile`). */
  readOnly: boolean;
  setIsDirty: (dirty: boolean) => void;
  /** Makes the viewer's save the preview's; returns the undo (usePreviewText). */
  registerSaveHandler: (handler: () => Promise<boolean>) => () => void;
  /** Where to open the file (`PreviewOpenAt`). */
  openAt?: PreviewOpenAt;
  /** A folder the preview shows as a file (a Zarr store, a UFO font; `folderFormats.ts`): leaves the preview and goes into it. */
  onOpenAsFolder?: () => void;
  /** A file outside the explorer that Collabora reads: where its WOPI is asked (`DetachedFile.office`). */
  detachedOffice?: string;
  /**
   * A still picture is taken of the preview (the page the chat draws a file
   * in, chat-view-file-as-image-2026-12-01.md): a viewer that moves by itself
   * (a model that turns) holds still.
   */
  still?: boolean;
}

/**
 * A file that is not the explorer's (a file of a conversation): only its
 * bytes, at `url`, which its owner made (chat-attachment-viewer-2026-11-24.md).
 * The preview reads nothing else of it (no thumbnail, rich metadata, OCR,
 * archive listing or photo record) and writes nothing back.
 */
export interface DetachedFile {
  /** The owner's id of it: the preview names it `detached:<id>`, which is no uuid of the explorer's. */
  id: string;
  url: string;
  /** Bytes; 0 when not known. */
  size: number;
  mime?: string;
  /**
   * Where Collabora's WOPI for it is asked (`{identifier, access_token}`),
   * when its owner serves it to Collabora: an Office file of a conversation
   * then opens there, read only (chat-attachment-office-2026-11-30.md).
   */
  office?: string;
}
