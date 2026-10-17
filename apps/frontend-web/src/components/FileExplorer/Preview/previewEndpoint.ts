import { api } from '../../../lib/api';

export type PreviewEndpointKind = 'content' | 'thumbnail' | 'metadata' | 'ocr' | 'archive' | 'rom-detect';

export interface PreviewEndpointContext {
  fileUuid: string;
  /** A shared file is read through the share's root: the same file routes. */
  shareToken?: string;
}

const SUB_PATHS: Record<PreviewEndpointKind, string> = {
  content: '',
  thumbnail: 'thumbnail',
  metadata: 'metadata/rich',
  ocr: 'metadata/ocr',
  archive: 'archive/contents',
  'rom-detect': 'rom/detect',
};

/**
 * Where the preview reads one thing about a file: its bytes, its thumbnail,
 * its rich metadata, its OCR, its archive listing, the ROM check. The owner
 * and a share link read the same `files/:uuid/...` routes from different
 * roots (`api.file`).
 */
export const previewEndpoint = (kind: PreviewEndpointKind, context: PreviewEndpointContext): string =>
  api.file(context.fileUuid, SUB_PATHS[kind], context.shareToken);
