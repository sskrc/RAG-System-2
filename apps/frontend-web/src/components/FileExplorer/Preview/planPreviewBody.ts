import type { ArchiveRoute } from './archiveRoute';
import { isArchiveFile, isAudioFile, isBinaryFile, isImageFile, isTextFile, isVideoFile } from '../../../utils/fileUtils';
import { MPEG_TS_SNIFF_BYTES, isMpegTsHead } from '../utils/mpegTsSniff';
import { headLooksBinary } from '../utils/previewText';

export interface PreviewBodyInput<V> {
  filename: string;
  /** The archive's listing is still coming. */
  loading: boolean;
  /** The registry's answer (`chooseViewer`), with the head once it is read. */
  viewer: { kind: 'viewer'; viewer: V } | { kind: 'needs-head' } | { kind: 'none' };
  /** The archive's listing has come in (or the caller passed one). */
  archiveListed: boolean;
  /** The rich metadata has come in: it says whether an archive is a Gerber set. */
  richMetadataKnown: boolean;
  /** There is a file to read at all. */
  canRead: boolean;
  /** What a container opens as (`routeArchive`): the Gerber set and the ROM are told from it. */
  archiveRoute: ArchiveRoute;
  /** The file's head (`usePreviewHead`), once read. */
  head: Uint8Array | 'unread' | 'failed';
  /** Only the file's bytes can be read (`DetachedFile`): an archive has no listing, and shows as hex. */
  bytesOnly?: boolean;
}

/** What the preview's body shows. */
export type PreviewBodyPlan<V> =
  | { kind: 'loading' }
  /** The head decides: read it, and ask again. */
  | { kind: 'needs-head' }
  | { kind: 'read-failed' }
  | { kind: 'inline-media' }
  | { kind: 'viewer'; viewer: V }
  | { kind: 'archive-loading' }
  | { kind: 'gerber-archive' }
  | { kind: 'emulator' }
  | { kind: 'archive' }
  | { kind: 'text' }
  | { kind: 'binary' }
  | { kind: 'audio-unplayable' };

/**
 * Picks the body of the file preview, first match wins:
 *
 * 1. still loading;
 * 2. the photo-and-info page: a photo or a video without a viewer of its
 *    own. A `.ts` is a video only when its first packets are a transport
 *    stream (mpegTsSniff.ts, PA-319); it is TypeScript otherwise;
 * 3. a dedicated viewer from the registry, which may have to see the head
 *    first (its `sniff`);
 * 4. an archive: its listing (waiting for the listing or the metadata that
 *    says whether it is a Gerber set), a Gerber set's rendering, a ROM set in
 *    the emulator;
 * 5. a ROM in the emulator;
 * 6. a binary format as hex (BinaryPreview reads its own head);
 * 7. audio no viewer plays: what the file is, and a download;
 * 8. anything else by its head: hex when it is binary (a UTF-16 or corrupt
 *    `.txt`, a binary `.dat`), else the text editor.
 *
 * Only the `.ts` check, 3 and 8 read the head, which is how the overlay
 * knows when to read it (`needs-head`). The overlay used to decide the page
 * (with a list of the images that have viewers), the `.ts` check and whether
 * to read the text (`needsPreviewText`) apart from this, and read the text
 * once more for the viewers that look at it
 * (architecture-review-viewer-sniff-2026-10-18.md).
 *
 * Images and videos never get past 2 and 3, so the branches the overlay used
 * to keep for them were never drawn (AR-115).
 */
export const planPreviewBody = <V>(input: PreviewBodyInput<V>): PreviewBodyPlan<V> => {
  const name = input.filename;
  const { head } = input;
  const byHead = (): PreviewBodyPlan<V> => {
    if (head === 'unread') return { kind: 'needs-head' };
    if (head === 'failed') return { kind: 'read-failed' };
    return headLooksBinary(head) ? { kind: 'binary' } : { kind: 'text' };
  };
  if (input.loading) return { kind: 'loading' };
  const transportStreamOrText = isVideoFile(name) && isTextFile(name);
  if (transportStreamOrText && typeof head === 'string') return byHead();
  const video = isVideoFile(name)
    && (!transportStreamOrText || (head instanceof Uint8Array && isMpegTsHead(head.subarray(0, MPEG_TS_SNIFF_BYTES))));
  if ((isImageFile(name) || video) && input.viewer.kind === 'none') return { kind: 'inline-media' };
  if (input.viewer.kind === 'viewer') return { kind: 'viewer', viewer: input.viewer.viewer };
  if (input.viewer.kind === 'needs-head') return head === 'failed' ? { kind: 'read-failed' } : { kind: 'needs-head' };
  if (isArchiveFile(name) && input.bytesOnly) return { kind: 'binary' };
  if (isArchiveFile(name)) {
    if (!input.archiveListed && !input.richMetadataKnown && input.canRead) return { kind: 'archive-loading' };
    if (input.archiveRoute === 'gerber') return { kind: 'gerber-archive' };
    if (input.archiveRoute === 'emulator') return { kind: 'emulator' };
    return { kind: 'archive' };
  }
  if (input.archiveRoute === 'emulator') return { kind: 'emulator' };
  if (isBinaryFile(name) && !isTextFile(name)) return { kind: 'binary' };
  if (isAudioFile(name) && !isTextFile(name)) return { kind: 'audio-unplayable' };
  return byHead();
};
