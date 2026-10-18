import { apiUrl, routes, type Route } from '../../../lib/api';

export type PreviewEndpointKind = 'content' | 'thumbnail' | 'metadata' | 'ocr' | 'archive' | 'rom-detect';

export interface PreviewEndpointContext {
  fileUuid: string;
  /** A shared file is read through the share's root: the same file routes. */
  shareToken?: string;
}

const ROUTES: Record<PreviewEndpointKind, Route<`files/:uuid${string}`, 'shared'>> = {
  content: routes.file,
  thumbnail: routes.fileThumbnail,
  metadata: routes.fileRichMetadata,
  ocr: routes.fileOcr,
  archive: routes.fileArchiveContents,
  'rom-detect': routes.fileRomDetect,
};

/**
 * Where the preview reads one thing about a file: its bytes, its thumbnail,
 * its rich metadata, its OCR, its archive listing, the ROM check. The owner
 * and a share link read the same `files/:uuid/...` routes from different
 * roots (`share`).
 */
export const previewEndpoint = (kind: PreviewEndpointKind, context: PreviewEndpointContext): string =>
  apiUrl(ROUTES[kind], { uuid: context.fileUuid }, { share: context.shareToken });
