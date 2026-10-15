import { isArchiveFile, isAudioFile, isBinaryFile, isTextFile } from '../../../utils/fileUtils';

export interface PreviewBodyInput<V> {
  filename: string;
  /** The bytes, the head or the `.ts` check are still being read. */
  loading: boolean;
  /** A photo or video the generic player plays: the picture-and-info page. */
  inlineMedia: boolean;
  /** The viewer the registry picked, once it has seen the text when it asks to. */
  viewer: V | null;
  /** The archive's listing has come in (or the caller passed one). */
  archiveListed: boolean;
  /** The rich metadata has come in: it says whether an archive is a Gerber set. */
  richMetadataKnown: boolean;
  /** There is a file to read at all. */
  canRead: boolean;
  gerberArchive: boolean;
  /** A ROM (or a `.zip` the server named as one) plays in the emulator. */
  emulator: boolean;
  /** The head read said binary. */
  headIsBinary: boolean;
  /** The head, or else the text as it stands, looks binary. */
  contentIsBinary: boolean;
}

/** What the preview's body shows. */
export type PreviewBodyPlan<V> =
  | { kind: 'loading' }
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
 * 2. the photo-and-info page (a photo, or a video the generic player plays);
 * 3. a dedicated viewer from the registry;
 * 4. an archive: its listing (waiting for the listing or the metadata that
 *    says whether it is a Gerber set), a Gerber set's rendering, a ROM set in
 *    the emulator;
 * 5. a ROM in the emulator;
 * 6. a text file as text, unless its head is binary (a UTF-16 or corrupt
 *    `.txt`) or it is a `.dat` holding binary;
 * 7. a binary format, or a binary `.dat`, as hex;
 * 8. audio no viewer plays: what the file is, and a download;
 * 9. anything else: binary as hex, else text.
 *
 * Images and videos never get past 2 and 3: every image has either the page
 * or a viewer of its own, and so does every video. The branches the overlay
 * used to keep for them were never drawn (AR-115).
 */
export const planPreviewBody = <V>(input: PreviewBodyInput<V>): PreviewBodyPlan<V> => {
  const name = input.filename;
  const dat = name.toLowerCase().endsWith('.dat');
  if (input.loading) return { kind: 'loading' };
  if (input.inlineMedia) return { kind: 'inline-media' };
  if (input.viewer) return { kind: 'viewer', viewer: input.viewer };
  if (isArchiveFile(name)) {
    if (!input.archiveListed && !input.richMetadataKnown && input.canRead) return { kind: 'archive-loading' };
    if (input.gerberArchive) return { kind: 'gerber-archive' };
    if (input.emulator) return { kind: 'emulator' };
    return { kind: 'archive' };
  }
  if (input.emulator) return { kind: 'emulator' };
  if (isTextFile(name) && !input.headIsBinary && !(dat && input.contentIsBinary)) return { kind: 'text' };
  if ((dat && input.contentIsBinary) || isBinaryFile(name)) return { kind: 'binary' };
  if (isAudioFile(name)) return { kind: 'audio-unplayable' };
  return input.contentIsBinary ? { kind: 'binary' } : { kind: 'text' };
};
