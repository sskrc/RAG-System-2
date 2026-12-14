import type { PhotoAssetResponse } from '../../types/api.generated';
import { errorMessage, isApiError, apiUrl, routes } from '../../lib/api';

/**
 * A photo as the API answers it: the stored row and where to read it
 * (`thumbnail_url`, …), and `match_frame_ms` when a search matched a video by
 * a frame. Made from the backend's struct (api.generated.ts).
 */
export type PhotoAsset = PhotoAssetResponse;

/** The photo views' name for `errorMessage` (it read an axios `response` the ApiError does not have). */
export const readError = (e: unknown, fallback: string) => errorMessage(e, fallback);

/**
 * The server refused because a shared album may hold only photos its owner
 * can write (security-review-2026-10-06.md SR-57): when the album is shared,
 * or when a photo is added to a shared one.
 */
export const isAlbumPhotoNotWritable = (e: unknown) =>
  isApiError(e) && e.status === 403 && e.code === 'album_photo_not_writable';

export const assetThumbnailUrl = (asset: Pick<PhotoAsset, 'file_uuid' | 'thumbnail_url' | 'preview_url'>) => {
  if (asset.thumbnail_url) return asset.thumbnail_url;
  if (asset.file_uuid) return apiUrl(routes.fileNamed, { uuid: asset.file_uuid, filename: 'thumbnail' });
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

/** A photo's file, saved by the browser under its name. */
export const downloadPhoto = (asset: Pick<PhotoAsset, 'content_url' | 'filename'>) => {
  const link = document.createElement('a');
  link.href = asset.content_url;
  link.download = asset.filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
};
