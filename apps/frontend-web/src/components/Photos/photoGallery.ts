import type { GpsBoundsValue } from './MapAreaPicker';
import type { PhotoAsset } from './photoShared';
import { assetThumbnailUrl } from './photoShared';
import { wholeThumbnailUrl } from '../FileExplorer/Viewers/Common/fileUrls';
import { apiUrl, routes } from '../../lib/api';

/**
 * Pure helpers behind the photo gallery: zoom arithmetic, date formatting and
 * calendar layout, and the client-side filter/sort that keeps a just-edited
 * asset in the right place without refetching the page.
 *
 * Split out of `PhotoExplorer.tsx` (3,797 lines) because none of it needs
 * React and all of it is worth testing directly — the same reasoning that
 * moved `previewZoomMath` (now `utils/`) and `ocrRegions` out of `FullPreviewOverlay`.
 */

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const GALLERY_ZOOM_MIN = 0.2;
export const GALLERY_ZOOM_MAX = 2.05;
export const GALLERY_WHEEL_ZOOM_SENSITIVITY = 0.0012;

export const PHOTO_PAGE_SIZE = 200;

/**
 * 検索タブが持つ絞り込み条件。`PhotoExplorer` の `filterValues` から
 * 表示だけの項目を落としたもので、`buildPhotoSearchPayload` の入力になる。
 */
export interface PhotoSearchFilters {
  query: string;
  camera: string;
  dateFrom: string;
  dateTo: string;
  gpsBounds: GpsBoundsValue | null;
  selectedPersonIds: number[];
  personMatch: 'any' | 'all';
  selectedClusterId: number | '';
  mediaType: PhotoMediaTypeFilter;
}

/** 検索タブの「種類」: 空は写真と動画の両方。値はサーバーの `media_type` と同じ。 */
export type PhotoMediaTypeFilter = '' | 'image' | 'video';

/**
 * 写真検索の唯一のペイロード。`POST {apiBase}/search` は所有者ビューにも
 * 共有ビューにもあり、`query` が空ならサーバーが時系列の SQL 経路に委譲する
 * ので、タブやモードで宛先を分ける必要はない (2026-09-20 に AI 検索トグルを
 * 撤去した)。`filters` が null のタブ (タイムラインなど) はページだけを送る。
 */
export const buildPhotoSearchPayload = (
  filters: PhotoSearchFilters | null,
  offset = 0,
): Record<string, unknown> => {
  const payload: Record<string, unknown> = { limit: PHOTO_PAGE_SIZE };
  if (offset > 0) payload.offset = offset;
  if (!filters) return payload;
  if (filters.query.trim()) payload.query = filters.query.trim();
  // The filter is the server's MediaFilter: each kind is one list.
  if (filters.camera.trim()) payload.cameras = [filters.camera.trim()];
  if (filters.gpsBounds) payload.gps_bounds = filters.gpsBounds;
  if (filters.dateFrom) payload.date_from = filters.dateFrom;
  if (filters.dateTo) payload.date_to = filters.dateTo;
  // Every group must be in the photo, any person of a group will do: "all"
  // is a group per person, "any" one group of them all.
  if (filters.selectedPersonIds.length > 0) {
    payload.person_groups = filters.personMatch === 'all'
      ? filters.selectedPersonIds.map((id) => [id])
      : [filters.selectedPersonIds];
  }
  if (filters.selectedClusterId) payload.cluster_ids = [filters.selectedClusterId];
  // サーバーは SQL で絞るだけでなく、ベクトルの候補もこの種類に絞る。
  // 動画だけを探すときに、候補の 300 件が静止画で埋まらないように。
  if (filters.mediaType) payload.media_type = filters.mediaType;
  return payload;
};

/** The whole picture while the preview loads, not the gallery's square. */
export const previewPosterUrl = (asset: PhotoAsset) => wholeThumbnailUrl(assetThumbnailUrl(asset));

export const faceThumbnailUrlById = (faceId: number, shareToken?: string) =>
  apiUrl(routes.photoFaceThumbnail, { id: faceId }, { share: shareToken });

export const formatLocalizedDate = (
  value: Date,
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions,
) => new Intl.DateTimeFormat(locale, options).format(value);

export const dateLabel = (asset: PhotoAsset, locale: string | undefined, unknownDate: string) => {
  if (asset.captured_at) {
    const date = new Date(asset.captured_at);
    if (!Number.isNaN(date.getTime())) {
      return formatLocalizedDate(date, locale, { year: 'numeric', month: 'long', day: 'numeric' });
    }
    return asset.captured_at.slice(0, 10);
  }
  if (asset.modified_at) {
    return formatLocalizedDate(new Date(asset.modified_at * 1000), locale, { year: 'numeric', month: 'long', day: 'numeric' });
  }
  return unknownDate;
};

/**
 * ミリ秒を再生位置の表記に直す。1 時間未満は `mm:ss`、1 時間以上は `h:mm:ss`。
 *
 * 検索が返す `match_frame_ms` を動画サムネの隅に出すためのもの。値はサーバー
 * 由来で、欠けていたり壊れていたりし得るので、**有限でない値と負の値は 0 に
 * 倒す** — バッジに `NaN:NaN` を出すくらいなら先頭を指した方がよく、プレイヤー
 * 側のシークもどのみち 0 に丸める。
 *
 * 分を 2 桁に詰めるのは、尺バッジ (`PhotoThumbnails.tsx` の
 * `formatVideoDuration`) と違って**並んだ数字を読み比べる**ためではなく、
 * 1 桁と 2 桁で幅が飛ばないようにするため。
 */
export const timecodeLabel = (milliseconds: number | null | undefined) => {
  const safe = typeof milliseconds === 'number' && Number.isFinite(milliseconds) && milliseconds > 0
    ? milliseconds
    : 0;
  const totalSeconds = Math.floor(safe / 1000);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  const mmss = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return hours > 0 ? `${hours}:${mmss}` : mmss;
};

/**
 * 検索が**絵で**当てた動画の時刻 (ミリ秒)、無ければ null。
 *
 * `media_type` まで見るのは、この型が検索応答以外 (タイムライン、アルバム) でも
 * 使い回されていて、そちらのサーバー経路は `match_frame_ms` を知らないため。
 * 0 は「先頭のキーフレームが当たった」という**正しい値**なので、
 * 有無の判定に真偽値を使わず null で分ける。
 */
export const matchFrameMs = (asset: PhotoAsset): number | null => {
  if (asset.media_type?.toLowerCase() !== 'video') return null;
  const value = asset.match_frame_ms;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, value);
};

export const parseDateInputValue = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
};

export const dateToInputValue = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export const addCalendarMonths = (date: Date, delta: number) => new Date(date.getFullYear(), date.getMonth() + delta, 1);

export const calendarDaysForMonth = (viewDate: Date) => {
  const firstOfMonth = new Date(viewDate.getFullYear(), viewDate.getMonth(), 1);
  const firstVisible = new Date(firstOfMonth);
  firstVisible.setDate(1 - firstOfMonth.getDay());
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(firstVisible);
    date.setDate(firstVisible.getDate() + index);
    return {
      date,
      key: dateToInputValue(date),
      inMonth: date.getMonth() === viewDate.getMonth(),
    };
  });
};

export interface AssetFilterSnapshot {
  query: string;
  camera: string;
  gpsBounds: GpsBoundsValue | null;
  dateFrom: string;
  dateTo: string;
  selectedClusterId: number | '';
  mediaType: PhotoMediaTypeFilter;
}

export const assetTime = (asset: PhotoAsset) => {
  if (asset.captured_at) {
    const captured = new Date(asset.captured_at).getTime();
    if (!Number.isNaN(captured)) return captured;
  }
  return (asset.modified_at || 0) * 1000;
};

export const sortPhotoAssets = (items: PhotoAsset[]) =>
  [...items].sort((left, right) => assetTime(right) - assetTime(left) || right.id - left.id);

export const assetMatchesLocalFilters = (asset: PhotoAsset, filters: AssetFilterSnapshot) => {
  if (filters.mediaType && (asset.media_type || '').toLowerCase() !== filters.mediaType) return false;

  const query = filters.query.trim().toLowerCase();
  if (query) {
    const haystack = [
      asset.filename,
      asset.virtual_path,
      asset.place_label,
      asset.camera_make,
      asset.camera_model,
      asset.lens_model,
    ].filter(Boolean).join(' ').toLowerCase();
    if (!haystack.includes(query)) return false;
  }

  const camera = filters.camera.trim().toLowerCase();
  if (camera) {
    const cameraText = [asset.camera_make, asset.camera_model, asset.lens_model].filter(Boolean).join(' ').toLowerCase();
    if (!cameraText.includes(camera)) return false;
  }

  if (filters.dateFrom && (!asset.captured_at || asset.captured_at.slice(0, 10) < filters.dateFrom)) return false;
  if (filters.dateTo && (!asset.captured_at || asset.captured_at.slice(0, 10) > filters.dateTo)) return false;

  if (filters.gpsBounds) {
    const { min_lat, max_lat, min_lon, max_lon } = filters.gpsBounds;
    if (typeof asset.gps_lat !== 'number' || typeof asset.gps_lon !== 'number') return false;
    if (asset.gps_lat < min_lat || asset.gps_lat > max_lat) return false;
    const lonOk = min_lon <= max_lon
      ? asset.gps_lon >= min_lon && asset.gps_lon <= max_lon
      : asset.gps_lon >= min_lon || asset.gps_lon <= max_lon;
    if (!lonOk) return false;
  }

  return true;
};

export const upsertPhotoAsset = (items: PhotoAsset[], asset: PhotoAsset, filters?: AssetFilterSnapshot, forceKeep = false) => {
  const without = items.filter((candidate) => candidate.id !== asset.id);
  if (!forceKeep && filters && !assetMatchesLocalFilters(asset, filters)) {
    return without;
  }
  return sortPhotoAssets([...without, asset]);
};

export const buildZoomedWidth = (baseWidth: number, zoom: number, minWidth: number, maxWidth: number) => (
  Math.round(clamp(baseWidth * zoom, minWidth, maxWidth))
);

export const buildGalleryColumns = (baseWidth: number, zoom: number, minWidth: number, maxWidth: number) => {
  const width = buildZoomedWidth(baseWidth, zoom, minWidth, maxWidth);
  // Keep the minimum tile width capped to the available container width so
  // zooming on narrow layouts never forces a horizontal scrollbar.
  return `repeat(auto-fill, minmax(min(${width}px, 100%), 1fr))`;
};
