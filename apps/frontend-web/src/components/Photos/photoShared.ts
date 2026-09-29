import { api } from '../../lib/api';

export interface PhotoAsset {
  id: number;
  file_uuid: string;
  ino: number;
  virtual_path: string;
  filename: string;
  media_type: 'image' | 'video' | string;
  mime?: string | null;
  extension: string;
  size: number;
  width?: number | null;
  height?: number | null;
  duration_ms?: number | null;
  /**
   * 検索が当てたキーフレームの時刻 (ミリ秒)。`POST {apiBase}/search` が
   * **動画を絵で当てたときだけ**返す。静止画と、テキスト経路で当たった動画では
   * **キーごと落ちる** (null ではない)。
   */
  match_frame_ms?: number;
  captured_at?: string | null;
  modified_at?: number | null;
  gps_lat?: number | null;
  gps_lon?: number | null;
  place_label?: string | null;
  full_address?: string | null;
  postal_code?: string | null;
  camera_make?: string | null;
  camera_model?: string | null;
  lens_model?: string | null;
  has_faces?: boolean;
  face_count?: number;
  photo_index_status?: string;
  last_error?: string | null;
  derivative_status?: string;
  derivative_error?: string | null;
  derivative_updated_at?: number | null;
  thumbnail_url?: string;
  content_url?: string;
  preview_url?: string;
  high_quality_url?: string | null;
  share_path?: string;
}

type ErrorLike = {
  response?: {
    data?: unknown;
  };
  message?: unknown;
};

export const readError = (e: unknown, fallback: string) => {
  const error = e as ErrorLike;
  const data = error?.response?.data;
  if (typeof data === 'string') return data;
  if (typeof data === 'object' && data !== null) {
    const body = data as { error?: unknown; detail?: unknown };
    if (typeof body.error === 'string') return body.error;
    if (typeof body.detail === 'string') return body.detail;
  }
  return typeof error?.message === 'string' ? error.message : fallback;
};

export const assetThumbnailUrl = (asset: Pick<PhotoAsset, 'file_uuid' | 'thumbnail_url' | 'preview_url'>) => {
  if (asset.thumbnail_url) return asset.thumbnail_url;
  if (asset.file_uuid) return api.fs(`files/${asset.file_uuid}/thumbnail`);
  if (asset.preview_url) return asset.preview_url;
  return '';
};

export const galleryThumbnailUrl = (asset: PhotoAsset) => assetThumbnailUrl(asset);

/** One page of a photo list the server pages (face clusters, similarity groups). */
export interface PhotoListPage<T> {
  items: T[];
  nextOffset: number;
  hasMore: boolean;
}

/**
 * Every item of a list paged by `next_offset` / `has_more`, reading at most
 * `maxPages` pages. The server leaves out what the viewer cannot see, so
 * `next_offset` is where the next page starts, not how many came back; the
 * cluster list used to be one page of 300, cut before that filtering (PA-59).
 */
export const readAllPages = async <T,>(
  fetchPage: (offset: number) => Promise<PhotoListPage<T>>,
  maxPages = 20,
): Promise<T[]> => {
  const all: T[] = [];
  let offset = 0;
  for (let page = 0; page < maxPages; page += 1) {
    const { items, nextOffset, hasMore } = await fetchPage(offset);
    all.push(...items);
    if (!hasMore || nextOffset <= offset) break;
    offset = nextOffset;
  }
  return all;
};

/** The body of a paged photo list, whatever the server put in it. */
export const photoListPage = <T,>(data: unknown, key: 'clusters' | 'groups'): PhotoListPage<T> => {
  const body = (data ?? {}) as Record<string, unknown>;
  const items = body[key];
  const nextOffset = Number(body.next_offset);
  return {
    items: Array.isArray(items) ? (items as T[]) : [],
    nextOffset: Number.isFinite(nextOffset) ? nextOffset : 0,
    hasMore: body.has_more === true,
  };
};
