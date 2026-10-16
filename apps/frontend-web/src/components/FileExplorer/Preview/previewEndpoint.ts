import { api } from '../../../lib/api';

export type PreviewEndpointKind = 'content' | 'thumbnail' | 'metadata' | 'ocr' | 'archive' | 'rom-detect';

export interface PreviewEndpointContext {
  fileUuid: string;
  /** A shared file is read through the share's public routes, named by `?uuid=`. */
  shareToken?: string;
}

const SUB_PATHS: Record<Exclude<PreviewEndpointKind, 'content' | 'thumbnail'>, string> = {
  metadata: 'metadata/rich',
  ocr: 'metadata/ocr',
  archive: 'archive/contents',
  'rom-detect': 'rom/detect',
};

/**
 * Where the preview reads one thing about a file: its bytes, its thumbnail,
 * its rich metadata, its OCR, its archive listing, the ROM check. The owner
 * reads `files/:uuid/...`; a share link reads `shares/:token/...?uuid=`.
 */
export const previewEndpoint = (kind: PreviewEndpointKind, context: PreviewEndpointContext): string => {
  if (context.shareToken) {
    const sub = kind === 'content' || kind === 'thumbnail' ? kind : SUB_PATHS[kind];
    const uuid = context.fileUuid.trim();
    const base = api.public(`shares/${context.shareToken}/${sub}`);
    return uuid ? `${base}?uuid=${encodeURIComponent(uuid)}` : base;
  }
  const sub = kind === 'content' ? '' : kind === 'thumbnail' ? 'thumbnail' : SUB_PATHS[kind];
  return sub ? api.fs(`files/${context.fileUuid}/${sub}`) : api.fs(`files/${context.fileUuid}`);
};
