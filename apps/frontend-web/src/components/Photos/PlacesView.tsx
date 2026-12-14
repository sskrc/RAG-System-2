import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient, apiUrl, routes } from '../../lib/api';
import { usePhotoEvents } from './photoEvents';
import { useTranslation } from 'react-i18next';
import { Check, Image as ImageIcon, Loader2, MapPin } from 'lucide-react';
import PhotoMap from './PhotoMap';
import type { PhotoGeoAsset } from './PhotoMap';
import { galleryThumbnailUrl, readError } from './photoShared';
import { SmartThumbnailImage, VideoDurationBadge } from './PhotoThumbnails';
import type { PhotoAsset } from './photoShared';
import type { PhotoSelectionActivationEvent } from './usePhotoMultiSelect';
import { placesUiMark, type PlacesUiHistoryEntry as PlacesEntry } from './placesShared';
import { markId, pushEntry, replaceEntry, useHistoryPop } from '../../router';
import styles from './PlacesView.module.css';

interface PhotoPlaceOption {
  key: string;
  label: string;
  // 近くの場所を 1 つにまとめたときの見出しと、まとめた場所の名前。
  // サーバーは label だけを返す (場所の名前は 1 つの規則で決まる)。
  display_label?: string | null;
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

type PlacesUiHistoryEntry = PlacesEntry<PlaceSelection>;

const placesMark = placesUiMark<PlaceSelection>();
const getPlacesUiHistoryEntry = (): PlacesUiHistoryEntry | null => placesMark.read();

const pushPlacesUiHistoryEntry = (selection: PlaceSelection) => {
  const entry: PlacesUiHistoryEntry = {
    id: markId('place'),
    pathname: window.location.pathname,
    selection,
  };
  pushEntry(null, placesMark.set(entry));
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

/** The changes to a photo that can move it to another place: its file, a rescan, its analysis. */
const PLACE_CHANGES: ReadonlySet<string> = new Set(['file_event', 'rescan', 'analysed']);
/** How long the places wait after the last such change before they are read again. */
const PLACES_SETTLE_MS = 2_000;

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

/**
 * The server-side filter of a selection: the place's names, matched exactly
 * so the photos are the ones the list counted, or the cluster's box.
 */
const selectionRequestFilter = (current: PlaceSelection) =>
  current.type === 'place'
    ? { place_labels: placeFilterLabels(current.place) }
    : { gps_bounds: current.bounds };

const PlacesEmptyState: React.FC<{ icon: React.ReactNode; label: string }> = ({ icon, label }) => (
  <div className={`glass ${styles.emptyState}`}>
    {icon}
    <div>{label}</div>
  </div>
);

const PlacesView: React.FC<{
  shareToken?: string;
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
  /** A right-click on a photo: its menu (photo-context-menu-2026-12-15.md). */
  onAssetMenu?: (event: React.MouseEvent, asset: PhotoAsset, items: PhotoAsset[]) => void;
}> = ({
  shareToken,
  gridColumns,
  gridGap,
  onOpenAsset,
  selectionMode = false,
  selectedAssetIds = new Set<number>(),
  onToggleAssetSelection,
  onActivateAsset,
  onAssetMenu,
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
    fine: t('photos.places.groupingFine'),
    normal: t('photos.places.groupingNormal'),
    wide: t('photos.places.groupingWide'),
    region: t('photos.places.groupingRegion'),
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
      replaceEntry(null, placesMark.set(updatedEntry));
      selectionHistoryEntryRef.current = updatedEntry;
      setSelection(nextSelection);
      return;
    }
    selectionHistoryEntryRef.current = pushPlacesUiHistoryEntry(nextSelection);
    setSelection(nextSelection);
  }, []);

  useHistoryPop(() => {
    const currentEntry = getPlacesUiHistoryEntry();
    if (currentEntry?.pathname === window.location.pathname) {
      selectionHistoryEntryRef.current = currentEntry;
      setSelection(currentEntry.selection);
    } else {
      selectionHistoryEntryRef.current = null;
      setSelection(null);
    }
  });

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

  // Read the places again, quietly: a photo was added, moved, read again or went, or the stream may
  // have missed something (live-sync-photos-2026-12-15.md P8). Indexing says much in a row, so a
  // read waits for a quiet moment.
  const [placesGeneration, setPlacesGeneration] = useState(0);
  const placesTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (placesTimerRef.current) clearTimeout(placesTimerRef.current);
  }, []);
  usePhotoEvents((batch) => {
    if (batch.anyDeleted) setPlaceAssets((prev) => prev.filter((asset) => !batch.isDeleted(asset)));
    const placesMayHaveChanged = batch.resync || batch.anyDeleted || batch.has('scan_completed') || batch.has('assets_moved')
      || batch.events.some((event) => event.type === 'asset_changed' && PLACE_CHANGES.has(event.reason));
    if (!placesMayHaveChanged) return;
    if (placesTimerRef.current) clearTimeout(placesTimerRef.current);
    placesTimerRef.current = setTimeout(() => {
      placesTimerRef.current = null;
      setPlacesGeneration((generation) => generation + 1);
    }, PLACES_SETTLE_MS);
  });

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
        .get<PhotoPlacesResponse>(apiUrl(routes.photoPlaces, { share: shareToken }))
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
          if (!cancelled && !silent) setError(readError(e, t('photos.errors.loadPlaces')));
        })
        .finally(() => {
          if (!cancelled && !silent) setLoading(false);
        });
    };
    fetchPlaces(placesGeneration > 0);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [shareToken, t, placesGeneration]);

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
      .post<PlaceAssetsResponse>(apiUrl(routes.photoSearch, { share: shareToken }), {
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
        if (!cancelled) setError(readError(e, t('photos.errors.loadAssets')));
      })
      .finally(() => {
        if (!cancelled) setPlaceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectionFilterKey, shareToken, t]);

  const loadMorePlaceAssets = useCallback(async () => {
    if (!selection || placeLoadingMore) return;
    setPlaceLoadingMore(true);
    const requestId = placeRequestSeqRef.current;
    try {
      const { data: response } = await apiClient.post<PlaceAssetsResponse>(apiUrl(routes.photoSearch, { share: shareToken }), {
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
      setError(readError(e, t('photos.errors.loadAssets')));
    } finally {
      setPlaceLoadingMore(false);
    }
  }, [selection, shareToken, placeLoadingMore, t]);

  const openAssetById = useCallback(async (assetId: number) => {
    try {
      const { data: response } = await apiClient.get<{ asset?: PhotoAsset }>(apiUrl(routes.photoAsset, { id: assetId }, { share: shareToken }));
      if (response?.asset) {
        const activeElement = document.activeElement;
        if (activeElement instanceof HTMLElement && activeElement !== document.body && activeElement !== document.documentElement) {
          activeElement.blur();
        }
        onOpenAsset(response.asset, [response.asset]);
      }
    } catch (e: unknown) {
      setError(readError(e, t('photos.errors.loadDetail')));
    }
  }, [shareToken, onOpenAsset, t]);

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
      onContextMenu={onAssetMenu ? (event) => {
        event.preventDefault();
        onAssetMenu(event, asset, items);
      } : undefined}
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
      className={`${styles.assetTile} ${selected ? styles.assetTileSelected : styles.assetTileUnselected}`}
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
        className={styles.assetImage}
      />
      <VideoDurationBadge
        mediaType={asset.media_type}
        durationMs={asset.duration_ms}
        label={t('preview.mediaInfo.video')}
      />
      {/* サムネイルの上に載るチェック。未選択時の下地・縁・ラベルは
          on-media 系(全テーマ同値)。選択時の塗りは単色なのでそのまま。 */}
      {selectionMode && (
        <span className={`${styles.assetTileCheck} ${selected ? styles.assetTileCheckSelected : styles.assetTileCheckUnselected}`}>
          {selected && <Check size={15} strokeWidth={3} />}
        </span>
      )}
    </div>
    );
  };

  const errorBanner = error ? (
    <div className={styles.errorBanner}>
      {error}
    </div>
  ) : null;

  if (loading && !data) {
    return <PlacesEmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('photos.loading.photos')} />;
  }

  if (selection) {
    const selectionLabel = selection.type === 'place'
      ? placeDisplayLabel(selection.place)
      : selection.label ?? t('photos.places.mapCluster');
    const selectionCount = selection.type === 'place' ? selection.place.asset_count : selection.count;
    return (
      <div className={styles.selectionView}>
        {errorBanner}
        <div className={styles.selectionHeader}>
          <div className={styles.selectionTitle}>
            <MapPin size={17} className={styles.selectionTitleIcon} />
            <span className="ui-text-ellipsis" >{selectionLabel}</span>
          </div>
          <div className={styles.selectionCount}>
            {t('photos.personView.photosCount', { count: selectionCount })}
          </div>
        </div>
        {placeLoading && placeAssets.length === 0 ? (
          <PlacesEmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('photos.loading.photos')} />
        ) : placeAssets.length === 0 ? (
          <PlacesEmptyState icon={<ImageIcon size={42} />} label={t('photos.empty.noPhotos')} />
        ) : (
          <>
            <div className={`places-grid ${styles.assetGrid}`} style={{ gridTemplateColumns: gridColumns, gap: gridGap }}>
              {placeAssets.map((asset) => assetTile(asset, placeAssets))}
            </div>
            {placeHasMore && (
              <div className={styles.loadMoreRow}>
                <button
                  type="button"
                  onClick={() => void loadMorePlaceAssets()}
                  disabled={placeLoadingMore}
                  className="ui-secondary-action"
                >
                  {placeLoadingMore ? <Loader2 size={15} className="animate-spin" /> : null}
                  {t('photos.places.loadMore')}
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
    <div className={styles.overviewView}>
      {errorBanner}
      {!hasAnything ? (
        <PlacesEmptyState icon={<MapPin size={42} />} label={t('photos.places.empty')} />
      ) : (
        <>
          {geoAssets.length > 0 && (
            <section
              className={`glass places-map-card ${styles.mapSection}`}
            >
              <PhotoMap
                points={geoAssets}
                onOpenAsset={(assetId) => void openAssetById(assetId)}
                onOpenCluster={openCluster}
              />
              <div
                className={styles.geoCountBadge}
              >
                {t('photos.places.geoCount', { count: data?.geo_asset_total ?? geoAssets.length })}
              </div>
            </section>
          )}

          {groupedPlaces.length > 0 && (
            <section>
              <div className={styles.placesHeader}>
                <strong className={styles.placesTitle}>{t('photos.places.title')}</strong>
                <span className={styles.placesCount}>
                  {t('photos.places.count', { count: groupedPlaces.length })}
                </span>
                <div
                  role="group"
                  aria-label={t('photos.places.grouping')}
                  className={styles.groupingToggle}
                >
                  {GROUPING_ORDER.map((option) => {
                    const active = option === grouping;
                    return (
                      <button
                        key={option}
                        type="button"
                        onClick={() => changeGrouping(option)}
                        aria-pressed={active}
                        className={`${styles.groupingOption} ${active ? styles.groupingOptionActive : styles.groupingOptionIdle}`}
                      >
                        {groupingLabels[option]}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className={`places-list-grid ${styles.placeCardGrid}`}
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
                      className={styles.placeCard}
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
                          className={styles.placeCoverImage}
                        />
                      ) : (
                        <span className="status-pane">
                          <MapPin size={26} />
                        </span>
                      )}
                      <span
                        className={styles.placeCaption}
                      >
                        <span className={`ui-text-ellipsis ${styles.placeLabel}`}>
                          {displayLabel}
                        </span>
                        <span className={`ui-text-ellipsis ${styles.placeMeta}`}>
                          {t('photos.personView.photosCount', { count: place.asset_count })}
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
