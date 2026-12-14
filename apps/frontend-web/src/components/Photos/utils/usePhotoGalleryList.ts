import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, apiUrl, routes } from '../../../lib/api';
import { readError, type PhotoAsset } from '../photoShared';
import type { PhotoPerson } from '../photoTypes';
import type { PhotoFilterValues } from '../PhotoFilterBar';
import { PHOTO_PAGE_SIZE, buildPhotoSearchPayload, sortPhotoAssets, upsertPhotoAsset } from '../photoGallery';
import type { AssetFilterSnapshot, PhotoSearchFilters } from '../photoGallery';
import { patchAssetIn, usePhotoAssetPatches, usePhotoEvents, type PhotoEventHub } from '../photoEvents';
import { LIVE_RELOAD, photoAssetsPage, usePagedPhotoQuery } from './usePagedPhotoQuery';

interface PhotoSearchResponse {
  assets?: PhotoAsset[];
  resolved_people?: PhotoPerson[];
  // サーバーがACLフィルタ後に消費したDBオフセット。返却件数はフィルタで
  // ページサイズを下回り得るため、続きはこの値から要求する。
  next_offset?: number;
  has_more?: boolean;
  // どの retriever が何件返したか / この 1 回で落ちたのはどれか。
  // `degraded` に "clip" があれば意味検索が効いていない。
  search_meta?: {
    retrievers?: Record<string, number>;
    degraded?: string[];
  };
}

/** What the timeline / search list keeps from the first page of a search. */
export interface GallerySearchMeta {
  resolvedPeople: PhotoPerson[];
  degraded: string[];
}

interface UsePhotoGalleryListOptions {
  shareToken?: string;
  /** The view's stream: the hook runs in the view, above the stream's context. */
  hub: PhotoEventHub;
  /** The search tab sends the filters; the timeline sends none. */
  search: boolean;
  filters: PhotoFilterValues;
  /** Off while another view shows: what is loaded stays for when it comes back. */
  enabled: boolean;
  onError: (message: string | null) => void;
}

/**
 * The timeline and the search results: one list on one route. With no query
 * the server answers from the time-ordered SQL path, so both come through
 * `POST {apiBase}/search`.
 *
 * Kept by the view rather than the timeline/search screen, so the results
 * and the scroll position are still there after a person opened from them
 * (PA-279: Back to the search is instant).
 */
export const usePhotoGalleryList = ({ shareToken, hub, search, filters, enabled, onError }: UsePhotoGalleryListOptions) => {
  const { t } = useTranslation();
  const {
    query,
    camera,
    dateFrom,
    dateTo,
    gpsBounds,
    selectedPersonIds,
    personMatch,
    selectedClusterId,
    mediaType,
  } = filters;

  // 検索タブの条件一式。他のタブ (タイムライン) は絞り込みを持たないので
  // null を渡し、ページだけのペイロードになる。
  const searchFilters = useMemo<PhotoSearchFilters | null>(() => (
    search
      ? { query, camera, dateFrom, dateTo, gpsBounds, selectedPersonIds, personMatch, selectedClusterId, mediaType }
      : null
  ), [camera, dateFrom, dateTo, gpsBounds, mediaType, personMatch, query, search, selectedClusterId, selectedPersonIds]);

  // キーはペイロードそのものなので、再描画 (打鍵など) では読み直さない。
  const payload = useMemo(() => buildPhotoSearchPayload(searchFilters), [searchFilters]);
  // クエリがあるときの並びは融合 (CLIP / テキスト / 語彙の RRF) の成果物
  // なので、ページを後ろに継ぐだけ。空クエリのときだけ、日付見出しが単調に
  // なるよう captured_at/modified_at の同じ優先順で並べ直す。
  const fusedOrder = typeof payload.query === 'string';
  const gallery = usePagedPhotoQuery<PhotoAsset, GallerySearchMeta>({
    key: `${shareToken} ${JSON.stringify(payload)}`,
    enabled,
    pageSize: PHOTO_PAGE_SIZE,
    fetchPage: async (offset, signal) => {
      const { data } = await apiClient.post<PhotoSearchResponse>(
        apiUrl(routes.photoSearch, { share: shareToken }),
        buildPhotoSearchPayload(searchFilters, offset),
        { signal },
      );
      return {
        ...photoAssetsPage(data, offset),
        meta: {
          resolvedPeople: Array.isArray(data?.resolved_people) ? data.resolved_people : [],
          degraded: Array.isArray(data?.search_meta?.degraded) ? data.search_meta.degraded : [],
        },
      };
    },
    merge: fusedOrder ? undefined : (loaded, batch) => sortPhotoAssets([...loaded, ...batch]),
    onStart: () => onError(null),
    onError: (e) => onError(readError(e, fusedOrder ? t('photos.errors.search') : t('photos.errors.loadAssets'))),
  });
  const { reload, setItems } = gallery;

  // 融合検索の並びはサーバーの成果物。SSE の差分で並べ替えない。
  const serverOrdered = search && query.trim().length > 0;
  const snapshot = useMemo<AssetFilterSnapshot>(() => ({
    query: search ? query : '',
    camera: search ? camera : '',
    gpsBounds: search ? gpsBounds : null,
    dateFrom: search ? dateFrom : '',
    dateTo: search ? dateTo : '',
    selectedClusterId: search ? selectedClusterId : '',
    mediaType: search ? mediaType : '',
  }), [camera, dateFrom, dateTo, gpsBounds, mediaType, query, search, selectedClusterId]);

  // While hidden (a person is open, another tab) a reload only marks the
  // list to be read again when it shows.
  usePhotoEvents((batch) => {
    if (batch.anyDeleted) setItems((prev) => prev.filter((asset) => !batch.isDeleted(asset)));
    const mustReload = batch.has('scan_completed')
      || batch.resync
      || batch.has('assets_moved')
      || batch.has('derivatives_invalidated')
      || batch.anyDeleted
      // Who is in a photo is not known here: a person filter has to ask again.
      || (batch.has('people_changed') && (selectedPersonIds.length > 0 || selectedClusterId !== ''))
      || (batch.changedAssetIds.size > 0 && selectedPersonIds.length > 0);
    // Read back as many as are loaded and swap them in once: reading only the
    // first page threw away what the user had scrolled through, and the
    // scroll position with it (PA-239).
    if (mustReload) {
      reload(LIVE_RELOAD);
      return;
    }
    if (batch.changedAssetIds.size === 0) return;
    void batch.details().then((details) => setItems((prev) => {
      let next = prev;
      for (const [assetId, detail] of details) {
        if (detail === 'gone') next = next.filter((asset) => asset.id !== assetId);
        // 融合検索の並びはサーバーの成果物。その場で差し替えるだけで、並べ替えない。
        else if (serverOrdered) next = next.map((asset) => (asset.id === assetId ? detail.asset : asset));
        else next = upsertPhotoAsset(next, detail.asset, snapshot);
      }
      return next;
    }));
  }, hub);

  // A preview made again: put the photo's new state in its row.
  usePhotoAssetPatches((patch) => setItems((prev) => patchAssetIn(prev, patch)), hub);

  return gallery;
};

export type PhotoGalleryList = ReturnType<typeof usePhotoGalleryList>;
