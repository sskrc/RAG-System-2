import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../../lib/api';
import { useTranslation } from 'react-i18next';
import { Check, Image as ImageIcon, Loader2, MapPin } from 'lucide-react';
import PhotoMap from './PhotoMap';
import type { PhotoGeoAsset } from './PhotoMap';
import { galleryThumbnailUrl, readError } from './photoShared';
import { SmartThumbnailImage, VideoDurationBadge } from './PhotoThumbnails';
import type { PhotoAsset } from './photoShared';
import type { PhotoSelectionActivationEvent } from './usePhotoMultiSelect';
import { PLACES_UI_HISTORY_KEY } from './placesShared';

interface PhotoPlaceOption {
  key: string;
  label: string;
  display_label?: string | null;
  // 同じ地名に解決された生のEXIF場所ラベル群。写真の絞り込みはこちらを使う。
  labels?: string[];
  asset_count: number;
  lat?: number | null;
  lon?: number | null;
  date_from?: string | null;
  date_to?: string | null;
  cover?: PhotoAsset | null;
}

interface PhotoPlacesResponse {
  places?: PhotoPlaceOption[];
  geo_assets?: PhotoGeoAsset[];
  geo_asset_total?: number;
  pending_geocode?: number;
}

interface PlaceAssetsResponse {
  assets?: PhotoAsset[];
  next_offset?: number;
  has_more?: boolean;
}

interface GpsBoundsFilter {
  min_lat: number;
  max_lat: number;
  min_lon: number;
  max_lon: number;
}

// ギャラリーとして開いている対象。場所カード(地名ラベルで絞り込み)と
// 地図クラスタ(座標範囲で絞り込み)の2系統がある。
type PlaceSelection =
  | { type: 'place'; place: PhotoPlaceOption }
  | { type: 'cluster'; bounds: GpsBoundsFilter; count: number; label: string | null };

const PLACE_PAGE_SIZE = 200;

interface PlacesUiHistoryEntry {
  id: string;
  pathname: string;
  selection: PlaceSelection;
}

let placesUiHistorySequence = 0;

const getPlacesUiHistoryEntry = (): PlacesUiHistoryEntry | null => {
  const state = window.history.state;
  if (!state || typeof state !== 'object') return null;
  const candidate = (state as Record<string, unknown>)[PLACES_UI_HISTORY_KEY];
  if (!candidate || typeof candidate !== 'object') return null;
  const entry = candidate as Partial<PlacesUiHistoryEntry>;
  if (
    typeof entry.id !== 'string'
    || typeof entry.pathname !== 'string'
    || !entry.selection
    || (entry.selection.type !== 'place' && entry.selection.type !== 'cluster')
  ) {
    return null;
  }
  return entry as PlacesUiHistoryEntry;
};

const pushPlacesUiHistoryEntry = (selection: PlaceSelection) => {
  const entry: PlacesUiHistoryEntry = {
    id: `place-${Date.now()}-${++placesUiHistorySequence}`,
    pathname: window.location.pathname,
    selection,
  };
  const currentState = window.history.state;
  const nextState = currentState && typeof currentState === 'object'
    ? { ...currentState, [PLACES_UI_HISTORY_KEY]: entry }
    : { [PLACES_UI_HISTORY_KEY]: entry };
  window.history.pushState(
    nextState,
    '',
    `${window.location.pathname}${window.location.search}${window.location.hash}`,
  );
  return entry;
};

// 場所カードのグルーピング粒度。半径(km)内の場所カードを1つに束ねる。
type PlaceGrouping = 'fine' | 'normal' | 'wide' | 'region';
const GROUPING_ORDER: PlaceGrouping[] = ['fine', 'normal', 'wide', 'region'];
const GROUPING_RADIUS_KM: Record<PlaceGrouping, number> = {
  fine: 0,
  normal: 3,
  wide: 15,
  region: 80,
};
const GROUPING_STORAGE_KEY = 'photoPlacesGrouping';

const loadStoredGrouping = (): PlaceGrouping => {
  try {
    const stored = window.localStorage.getItem(GROUPING_STORAGE_KEY);
    if (stored && (GROUPING_ORDER as string[]).includes(stored)) return stored as PlaceGrouping;
  } catch {
    // localStorage不可の環境ではデフォルトのまま
  }
  return 'normal';
};

const haversineKm = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

// 未解決の生EXIFラベル("+35.68+139.69/" など)をタイトルに使わないための判定
const coordinateLikeLabel = (value: string) => /^[+\-\d.,;/\s°]+$/.test(value.trim());

const yearOf = (value?: string | null) => {
  if (!value) return null;
  const year = value.slice(0, 4);
  return /^\d{4}$/.test(year) ? year : null;
};

const placeDateRangeLabel = (place: PhotoPlaceOption) => {
  const from = yearOf(place.date_from);
  const to = yearOf(place.date_to);
  if (!from && !to) return null;
  if (from && to && from !== to) return `${from} – ${to}`;
  return from ?? to;
};

const placeDisplayLabel = (place: PhotoPlaceOption) => place.display_label?.trim() || place.label;

const placeFilterLabels = (place: PhotoPlaceOption) =>
  place.labels && place.labels.length > 0 ? place.labels : [place.label];

/** The server-side filter of a selection: the place's labels, or the cluster's box. */
const selectionRequestFilter = (current: PlaceSelection) =>
  current.type === 'place'
    ? { places: placeFilterLabels(current.place) }
    : { gps_bounds: current.bounds };

const PlacesEmptyState: React.FC<{ icon: React.ReactNode; label: string }> = ({ icon, label }) => (
  <div className="glass" style={{ minHeight: '240px', borderRadius: 'var(--radius-2)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', gap: 'var(--space-4)' }}>
    {icon}
    <div>{label}</div>
  </div>
);

const PlacesView: React.FC<{
  apiBasePath: string;
  gridColumns: string;
  gridGap: string;
  onOpenAsset: (asset: PhotoAsset, items: PhotoAsset[]) => void;
  selectionMode?: boolean;
  selectedAssetIds?: Set<number>;
  onToggleAssetSelection?: (assetId: number) => void;
  onActivateAsset?: (
    event: PhotoSelectionActivationEvent,
    asset: PhotoAsset,
    items: PhotoAsset[],
  ) => void;
}> = ({
  apiBasePath,
  gridColumns,
  gridGap,
  onOpenAsset,
  selectionMode = false,
  selectedAssetIds = new Set<number>(),
  onToggleAssetSelection,
  onActivateAsset,
}) => {
  const { t } = useTranslation();
  const initialHistoryEntry = getPlacesUiHistoryEntry();
  const initialSelectionEntry = initialHistoryEntry?.pathname === window.location.pathname
    ? initialHistoryEntry
    : null;
  const [data, setData] = useState<PhotoPlacesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<PlaceSelection | null>(() => initialSelectionEntry?.selection ?? null);
  const [grouping, setGrouping] = useState<PlaceGrouping>(loadStoredGrouping);
  const [placeAssets, setPlaceAssets] = useState<PhotoAsset[]>([]);
  const [placeLoading, setPlaceLoading] = useState(false);
  const [placeLoadingMore, setPlaceLoadingMore] = useState(false);
  const [placeHasMore, setPlaceHasMore] = useState(false);
  const placeRequestSeqRef = useRef(0);
  const placeNextOffsetRef = useRef(0);
  const selectionHistoryEntryRef = useRef<PlacesUiHistoryEntry | null>(initialSelectionEntry);

  const places = useMemo(() => data?.places ?? [], [data]);
  const geoAssets = useMemo(() => data?.geo_assets ?? [], [data]);

  const groupingLabels: Record<PlaceGrouping, string> = {
    fine: t('photos.places.groupingFine', 'Fine'),
    normal: t('photos.places.groupingNormal', 'Normal'),
    wide: t('photos.places.groupingWide', 'Wide'),
    region: t('photos.places.groupingRegion', 'Region'),
  };

  const changeGrouping = useCallback((next: PlaceGrouping) => {
    setGrouping(next);
    try {
      window.localStorage.setItem(GROUPING_STORAGE_KEY, next);
    } catch {
      // 保存できなくても表示には影響しない
    }
  }, []);

  const openSelection = useCallback((nextSelection: PlaceSelection) => {
    const currentEntry = getPlacesUiHistoryEntry();
    if (
      currentEntry
      && currentEntry.pathname === window.location.pathname
      && currentEntry.id === selectionHistoryEntryRef.current?.id
    ) {
      const updatedEntry = { ...currentEntry, selection: nextSelection };
      window.history.replaceState(
        {
          ...(window.history.state as Record<string, unknown>),
          [PLACES_UI_HISTORY_KEY]: updatedEntry,
        },
        '',
        `${window.location.pathname}${window.location.search}${window.location.hash}`,
      );
      selectionHistoryEntryRef.current = updatedEntry;
      setSelection(nextSelection);
      return;
    }
    selectionHistoryEntryRef.current = pushPlacesUiHistoryEntry(nextSelection);
    setSelection(nextSelection);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const currentEntry = getPlacesUiHistoryEntry();
      if (currentEntry?.pathname === window.location.pathname) {
        selectionHistoryEntryRef.current = currentEntry;
        setSelection(currentEntry.selection);
      } else {
        selectionHistoryEntryRef.current = null;
        setSelection(null);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // 粒度に応じて近接する場所カードを1枚に統合する。写真枚数の多い場所を
  // 核にして半径内の場所を吸収する貪欲法。座標のない場所は統合しない。
  const groupedPlaces = useMemo(() => {
    const radius = GROUPING_RADIUS_KM[grouping];
    if (radius <= 0 || places.length === 0) return places;
    const sorted = [...places].sort((a, b) => b.asset_count - a.asset_count);
    const used = new Set<string>();
    const result: PhotoPlaceOption[] = [];
    for (const seed of sorted) {
      if (used.has(seed.key)) continue;
      used.add(seed.key);
      if (seed.lat == null || seed.lon == null) {
        result.push(seed);
        continue;
      }
      const members = [seed];
      for (const other of sorted) {
        if (used.has(other.key) || other.lat == null || other.lon == null) continue;
        if (haversineKm(seed.lat, seed.lon, other.lat, other.lon) <= radius) {
          used.add(other.key);
          members.push(other);
        }
      }
      if (members.length === 1) {
        result.push(seed);
        continue;
      }
      const labels = members.flatMap(placeFilterLabels);
      const dateFroms = members.map((m) => m.date_from).filter((v): v is string => !!v);
      const dateTos = members.map((m) => m.date_to).filter((v): v is string => !!v);
      result.push({
        ...seed,
        display_label: `${placeDisplayLabel(seed)} ${t('photos.places.groupedSuffix', {
          count: members.length - 1,
          defaultValue: '+{{count}} places',
        })}`,
        labels: Array.from(new Set(labels)),
        asset_count: members.reduce((sum, m) => sum + m.asset_count, 0),
        date_from: dateFroms.length > 0 ? dateFroms.reduce((a, b) => (a < b ? a : b)) : null,
        date_to: dateTos.length > 0 ? dateTos.reduce((a, b) => (a > b ? a : b)) : null,
      });
    }
    result.sort(
      (a, b) =>
        b.asset_count - a.asset_count ||
        placeDisplayLabel(a).toLowerCase().localeCompare(placeDisplayLabel(b).toLowerCase()),
    );
    return result;
  }, [places, grouping, t]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let polls = 0;
    const fetchPlaces = (silent: boolean) => {
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      apiClient
        .get<PhotoPlacesResponse>(`${apiBasePath}/places`)
        .then(({ data: response }) => {
          if (cancelled) return;
          setData(response ?? {});
          // 座標ラベルの地名解決はサーバーがバックグラウンドで進める
          // (Nominatimの制限で約1件/秒)。未解決が残る間は静かに再取得して
          // 座標表示を地名・施設名に置き換えていく。無応答時の無限ポーリング
          // を避けるため回数は打ち切る。
          if ((response?.pending_geocode ?? 0) > 0 && polls < 18) {
            polls += 1;
            timer = setTimeout(() => fetchPlaces(true), 10_000);
          }
        })
        .catch((e: unknown) => {
          if (!cancelled && !silent) setError(readError(e, t('photos.errors.loadPlaces', 'Failed to load places')));
        })
        .finally(() => {
          if (!cancelled && !silent) setLoading(false);
        });
    };
    fetchPlaces(false);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [apiBasePath, t]);

  // What the gallery is fetched by. Closing a preview goes Back, and the
  // popstate hands over the selection read out of history.state: a new
  // object for the same place, which used to refetch page 1 and drop what
  // "Load more" had added and the scroll position (PA-280). Keyed by the
  // filter instead, the same place is not read again.
  const selectionFilterKey = selection ? JSON.stringify(selectionRequestFilter(selection)) : null;

  useEffect(() => {
    // 選択が切り替わったら、前の選択宛ての「もっと読み込む」応答を無効化する
    placeRequestSeqRef.current += 1;
    if (selectionFilterKey === null) {
      setPlaceAssets([]);
      setPlaceHasMore(false);
      return undefined;
    }
    let cancelled = false;
    setPlaceLoading(true);
    setError(null);
    apiClient
      .post<PlaceAssetsResponse>(`${apiBasePath}/assets`, {
        ...JSON.parse(selectionFilterKey),
        limit: PLACE_PAGE_SIZE,
      })
      .then(({ data: response }) => {
        if (cancelled) return;
        const batch = Array.isArray(response?.assets) ? response.assets : [];
        setPlaceAssets(batch);
        placeNextOffsetRef.current = typeof response?.next_offset === 'number' ? response.next_offset : batch.length;
        setPlaceHasMore(typeof response?.has_more === 'boolean' ? response.has_more : batch.length >= PLACE_PAGE_SIZE);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(readError(e, t('photos.errors.loadAssets', 'Failed to load photo assets')));
      })
      .finally(() => {
        if (!cancelled) setPlaceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectionFilterKey, apiBasePath, t]);

  const loadMorePlaceAssets = useCallback(async () => {
    if (!selection || placeLoadingMore) return;
    setPlaceLoadingMore(true);
    const requestId = placeRequestSeqRef.current;
    try {
      const { data: response } = await apiClient.post<PlaceAssetsResponse>(`${apiBasePath}/assets`, {
        ...selectionRequestFilter(selection),
        limit: PLACE_PAGE_SIZE,
        offset: placeNextOffsetRef.current,
      });
      if (requestId !== placeRequestSeqRef.current) return;
      const batch = Array.isArray(response?.assets) ? response.assets : [];
      placeNextOffsetRef.current = typeof response?.next_offset === 'number'
        ? response.next_offset
        : placeNextOffsetRef.current + batch.length;
      setPlaceHasMore(typeof response?.has_more === 'boolean' ? response.has_more : batch.length >= PLACE_PAGE_SIZE);
      if (batch.length > 0) {
        setPlaceAssets((prev) => {
          const seen = new Set(prev.map((asset) => asset.id));
          const fresh = batch.filter((asset) => !seen.has(asset.id));
          return fresh.length > 0 ? [...prev, ...fresh] : prev;
        });
      }
    } catch (e: unknown) {
      if (requestId !== placeRequestSeqRef.current) return;
      setError(readError(e, t('photos.errors.loadAssets', 'Failed to load photo assets')));
    } finally {
      setPlaceLoadingMore(false);
    }
  }, [selection, apiBasePath, placeLoadingMore, t]);

  const openAssetById = useCallback(async (assetId: number) => {
    try {
      const { data: response } = await apiClient.get<{ asset?: PhotoAsset }>(`${apiBasePath}/assets/${assetId}`);
      if (response?.asset) {
        const activeElement = document.activeElement;
        if (activeElement instanceof HTMLElement && activeElement !== document.body && activeElement !== document.documentElement) {
          activeElement.blur();
        }
        onOpenAsset(response.asset, [response.asset]);
      }
    } catch (e: unknown) {
      setError(readError(e, t('photos.errors.loadDetail', 'Failed to load photo detail')));
    }
  }, [apiBasePath, onOpenAsset, t]);

  // 地図クラスタのクリック: そのクラスタに含まれる写真だけのギャラリーを開く。
  // クラスタの座標範囲(バウンディングボックス)をサーバー側フィルタに使う。
  const openCluster = useCallback((items: PhotoGeoAsset[]) => {
    if (items.length === 0) return;
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;
    const labelCounts = new Map<string, number>();
    for (const item of items) {
      minLat = Math.min(minLat, item.lat);
      maxLat = Math.max(maxLat, item.lat);
      minLon = Math.min(minLon, item.lon);
      maxLon = Math.max(maxLon, item.lon);
      const label = item.place_label?.trim();
      if (label && !coordinateLikeLabel(label)) {
        labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
      }
    }
    let topLabel: string | null = null;
    let topCount = 0;
    for (const [label, count] of labelCounts) {
      if (count > topCount) {
        topCount = count;
        topLabel = label;
      }
    }
    // 境界上の写真が浮動小数の丸めで漏れないよう僅かに広げる
    const EPS = 1e-6;
    openSelection({
      type: 'cluster',
      count: items.length,
      label: topLabel,
      bounds: {
        min_lat: minLat - EPS,
        max_lat: maxLat + EPS,
        min_lon: minLon - EPS,
        max_lon: maxLon + EPS,
      },
    });
  }, [openSelection]);

  const assetTile = (asset: PhotoAsset, items: PhotoAsset[]) => {
    const selected = selectedAssetIds.has(asset.id);
    const activate = (event: PhotoSelectionActivationEvent) => {
      if (onActivateAsset) onActivateAsset(event, asset, items);
      else if (selectionMode) onToggleAssetSelection?.(asset.id);
      else onOpenAsset(asset, items);
    };
    return (
    <div
      key={asset.id}
      data-photo-gallery-item={asset.id}
      data-file-id={asset.id}
      data-file-check={selectionMode ? 'true' : undefined}
      onClick={(event) => activate(event)}
      role="button"
      tabIndex={0}
      aria-pressed={selectionMode ? selected : undefined}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activate(event);
        }
      }}
      style={{
        position: 'relative',
        padding: 0,
        border: selected ? '3px solid var(--accent-primary)' : 'none',
        borderRadius: 0,
        overflow: 'hidden',
        cursor: 'pointer',
        // 写真が載る床とその上のラベル。テーマで反転させない
        // (明テーマの --text-primary はほぼ黒で、写真の上では読めない)。
        background: 'var(--media-ground)',
        color: 'var(--on-media-text)',
        textAlign: 'left',
        aspectRatio: '1 / 1',
        display: 'block',
        minWidth: 0,
      }}
      title={asset.filename}
      aria-label={asset.filename}
    >
      <SmartThumbnailImage
        src={galleryThumbnailUrl(asset)}
        alt=""
        fallback={
          <span className="status-pane">
            <ImageIcon size={24} />
          </span>
        }
        style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'center', display: 'block' }}
      />
      <VideoDurationBadge
        mediaType={asset.media_type}
        durationMs={asset.duration_ms}
        label={t('preview.mediaInfo.video', 'Video')}
      />
      {/* サムネイルの上に載るチェック。未選択時の下地・縁・ラベルは
          on-media 系(全テーマ同値)。選択時の塗りは単色なのでそのまま。 */}
      {selectionMode && (
        <span style={{ position: 'absolute', top: 7, right: 7, zIndex: 5, width: 24, height: 24, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: selected ? 'var(--info-solid)' : 'var(--on-media-plate)', border: '2px solid var(--on-media-border)', color: 'var(--on-media-text)' }}>
          {selected && <Check size={15} strokeWidth={3} />}
        </span>
      )}
    </div>
    );
  };

  const errorBanner = error ? (
    <div style={{ marginBottom: 'var(--space-5)', padding: 'var(--space-5)', borderRadius: 'var(--radius-2)', color: 'var(--danger)', background: 'var(--danger-soft)', border: '1px solid var(--danger-border)' }}>
      {error}
    </div>
  ) : null;

  if (loading && !data) {
    return <PlacesEmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('photos.loading.photos', 'Loading photos...')} />;
  }

  if (selection) {
    const selectionLabel = selection.type === 'place'
      ? placeDisplayLabel(selection.place)
      : selection.label ?? t('photos.places.mapCluster', 'Selected map area');
    const selectionCount = selection.type === 'place' ? selection.place.asset_count : selection.count;
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
        {errorBanner}
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-bold)', display: 'flex', alignItems: 'center', gap: 'var(--space-3)', minWidth: 0 }}>
            <MapPin size={17} style={{ flex: '0 0 auto' }} />
            <span className="ui-text-ellipsis" >{selectionLabel}</span>
          </div>
          <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', marginTop: 'var(--space-1)' }}>
            {t('photos.personView.photosCount', { count: selectionCount, defaultValue: '{{count}} photos' })}
          </div>
        </div>
        {placeLoading && placeAssets.length === 0 ? (
          <PlacesEmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('photos.loading.photos', 'Loading photos...')} />
        ) : placeAssets.length === 0 ? (
          <PlacesEmptyState icon={<ImageIcon size={42} />} label={t('photos.empty.noPhotos', 'No photos indexed yet')} />
        ) : (
          <>
            <div className="places-grid" style={{ display: 'grid', gridTemplateColumns: gridColumns, gap: gridGap }}>
              {placeAssets.map((asset) => assetTile(asset, placeAssets))}
            </div>
            {placeHasMore && (
              <div style={{ display: 'flex', justifyContent: 'center', padding: 'var(--space-4) 0' }}>
                <button
                  type="button"
                  onClick={() => void loadMorePlaceAssets()}
                  disabled={placeLoadingMore}
                  className="ui-secondary-action"
                >
                  {placeLoadingMore ? <Loader2 size={15} className="animate-spin" /> : null}
                  {t('photos.places.loadMore', 'Load more')}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  const hasAnything = places.length > 0 || geoAssets.length > 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      {errorBanner}
      {!hasAnything ? (
        <PlacesEmptyState icon={<MapPin size={42} />} label={t('photos.places.empty', 'No photos with location info yet')} />
      ) : (
        <>
          {geoAssets.length > 0 && (
            <section
              className="glass places-map-card"
              style={{
                overflow: 'hidden',
                position: 'relative',
              }}
            >
              <PhotoMap
                points={geoAssets}
                onOpenAsset={(assetId) => void openAssetById(assetId)}
                onOpenCluster={openCluster}
              />
              <div
                style={{
                  position: 'absolute',
                  top: 10,
                  right: 10,
                  zIndex: 1000,
                  padding: 'var(--space-2) var(--space-4)',
                  borderRadius: 'var(--radius-pill)',
                  // 地図の上に浮く枚数バッジ。中身は枠線もラベルも
                  // クロームのトークンなので、下地もクローム側で揃える。
                  background: 'var(--panel-strong)',
                  border: '1px solid var(--border-color)',
                  color: 'var(--text-primary)',
                  fontSize: 'var(--text-2)',
                  fontWeight: 'var(--weight-bold)',
                  pointerEvents: 'none',
                }}
              >
                {t('photos.places.geoCount', { count: data?.geo_asset_total ?? geoAssets.length, defaultValue: '{{count}} photos on map' })}
              </div>
            </section>
          )}

          {groupedPlaces.length > 0 && (
            <section>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', margin: 'var(--space-1) var(--space-1) var(--space-4)', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 'var(--text-3)' }}>{t('photos.places.title', 'Places')}</strong>
                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
                  {t('photos.places.count', { count: groupedPlaces.length, defaultValue: '{{count}} places' })}
                </span>
                <div
                  role="group"
                  aria-label={t('photos.places.grouping', 'Grouping size')}
                  style={{
                    marginLeft: 'auto',
                    display: 'flex',
                    gap: 'var(--space-1)',
                    padding: 'var(--space-1)',
                    borderRadius: 'var(--radius-pill)',
                    border: '1px solid var(--border-color)',
                    background: 'var(--surface-hover)',
                  }}
                >
                  {GROUPING_ORDER.map((option) => {
                    const active = option === grouping;
                    return (
                      <button
                        key={option}
                        type="button"
                        onClick={() => changeGrouping(option)}
                        aria-pressed={active}
                        style={{
                          padding: 'var(--space-1) var(--space-4)',
                          borderRadius: 'var(--radius-pill)',
                          border: 'none',
                          cursor: 'pointer',
                          fontSize: 'var(--text-2)',
                          fontWeight: 'var(--weight-bold)',
                          whiteSpace: 'nowrap',
                          background: active ? 'var(--accent-solid)' : 'transparent',
                          color: active ? 'var(--on-solid)' : 'var(--text-muted)',
                        }}
                      >
                        {groupingLabels[option]}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="places-list-grid"
                style={{
                  display: 'grid',
                  gap: 'var(--space-4)',
                }}
              >
                {groupedPlaces.map((place) => {
                  const rangeLabel = placeDateRangeLabel(place);
                  const displayLabel = placeDisplayLabel(place);
                  return (
                    <button
                      key={place.key}
                      type="button"
                      onClick={() => openSelection({ type: 'place', place })}
                      aria-label={displayLabel}
                      title={displayLabel}
                      style={{
                        position: 'relative',
                        padding: 0,
                        border: '1px solid var(--border-color)',
                        borderRadius: 'var(--radius-2)',
                        overflow: 'hidden',
                        cursor: 'pointer',
                        background: 'var(--media-ground)',
                        color: 'var(--on-media-text)',
                        textAlign: 'left',
                        aspectRatio: '4 / 3',
                        minWidth: 0,
                        display: 'block',
                      }}
                    >
                      {place.cover ? (
                        <SmartThumbnailImage
                          src={galleryThumbnailUrl(place.cover)}
                          alt=""
                          fallback={
                            <span className="status-pane">
                              <MapPin size={26} />
                            </span>
                          }
                          style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'center', display: 'block' }}
                        />
                      ) : (
                        <span className="status-pane">
                          <MapPin size={26} />
                        </span>
                      )}
                      <span
                        style={{
                          position: 'absolute',
                          left: 0,
                          right: 0,
                          bottom: 0,
                          padding: 'var(--space-7) var(--space-4) var(--space-4)',
                          // カバー写真を暗くして地名を読ませるスクリム
                          background: 'linear-gradient(180deg, transparent 0%, var(--on-media-scrim) 78%)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 'var(--space-1)',
                          minWidth: 0,
                        }}
                      >
                        <span className="ui-text-ellipsis" style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)' }}>
                          {displayLabel}
                        </span>
                        <span className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', color: 'var(--on-media-text-muted)' }}>
                          {t('photos.personView.photosCount', { count: place.asset_count, defaultValue: '{{count}} photos' })}
                          {rangeLabel ? ` · ${rangeLabel}` : ''}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
};

export default PlacesView;
