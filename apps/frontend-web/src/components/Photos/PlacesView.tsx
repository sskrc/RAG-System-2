import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Image as ImageIcon, Loader2, MapPin } from 'lucide-react';
import PhotoMap from './PhotoMap';
import type { PhotoGeoAsset } from './PhotoMap';
import { SmartThumbnailImage, galleryThumbnailUrl, readError } from './photoShared';
import type { PhotoAsset } from './photoShared';

interface PhotoPlaceOption {
  key: string;
  label: string;
  display_label?: string | null;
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
}

interface PlaceAssetsResponse {
  assets?: PhotoAsset[];
}

const PLACE_PAGE_SIZE = 200;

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

const PlacesEmptyState: React.FC<{ icon: React.ReactNode; label: string }> = ({ icon, label }) => (
  <div className="glass" style={{ minHeight: '240px', borderRadius: '8px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', gap: '10px' }}>
    {icon}
    <div>{label}</div>
  </div>
);

const PlacesView: React.FC<{
  apiBasePath: string;
  isMobile: boolean;
  gridColumns: string;
  gridGap: string;
  onOpenAsset: (asset: PhotoAsset, items: PhotoAsset[]) => void;
}> = ({ apiBasePath, isMobile, gridColumns, gridGap, onOpenAsset }) => {
  const { t } = useTranslation();
  const [data, setData] = useState<PhotoPlacesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activePlace, setActivePlace] = useState<PhotoPlaceOption | null>(null);
  const [placeAssets, setPlaceAssets] = useState<PhotoAsset[]>([]);
  const [placeLoading, setPlaceLoading] = useState(false);
  const [placeLoadingMore, setPlaceLoadingMore] = useState(false);
  const [placeHasMore, setPlaceHasMore] = useState(false);
  const placeRequestSeqRef = useRef(0);

  const places = useMemo(() => data?.places ?? [], [data]);
  const geoAssets = useMemo(() => data?.geo_assets ?? [], [data]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    axios
      .get<PhotoPlacesResponse>(`${apiBasePath}/places`)
      .then(({ data: response }) => {
        if (!cancelled) setData(response ?? {});
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(readError(e, t('photos.errors.loadPlaces', 'Failed to load places')));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [apiBasePath, t]);

  useEffect(() => {
    // 場所が切り替わったら、前の場所宛ての「もっと読み込む」応答を無効化する
    placeRequestSeqRef.current += 1;
    if (!activePlace) {
      setPlaceAssets([]);
      setPlaceHasMore(false);
      return undefined;
    }
    let cancelled = false;
    setPlaceLoading(true);
    setError(null);
    axios
      .post<PlaceAssetsResponse>(`${apiBasePath}/assets`, {
        places: [activePlace.label],
        limit: PLACE_PAGE_SIZE,
      })
      .then(({ data: response }) => {
        if (cancelled) return;
        const batch = Array.isArray(response?.assets) ? response.assets : [];
        setPlaceAssets(batch);
        setPlaceHasMore(batch.length >= PLACE_PAGE_SIZE);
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
  }, [activePlace, apiBasePath, t]);

  const loadMorePlaceAssets = useCallback(async () => {
    if (!activePlace || placeLoadingMore) return;
    setPlaceLoadingMore(true);
    const requestId = placeRequestSeqRef.current;
    try {
      const { data: response } = await axios.post<PlaceAssetsResponse>(`${apiBasePath}/assets`, {
        places: [activePlace.label],
        limit: PLACE_PAGE_SIZE,
        offset: placeAssets.length,
      });
      if (requestId !== placeRequestSeqRef.current) return;
      const batch = Array.isArray(response?.assets) ? response.assets : [];
      setPlaceHasMore(batch.length >= PLACE_PAGE_SIZE);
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
  }, [activePlace, apiBasePath, placeAssets.length, placeLoadingMore, t]);

  const openAssetById = useCallback(async (assetId: number) => {
    try {
      const { data: response } = await axios.get<{ asset?: PhotoAsset }>(`${apiBasePath}/assets/${assetId}`);
      if (response?.asset) {
        const activeElement = document.activeElement;
        if (activeElement instanceof HTMLElement && activeElement !== document.body && activeElement !== document.documentElement) {
          activeElement.blur();
        }
        onOpenAsset(response.asset, geoAssets);
      }
    } catch (e: unknown) {
      setError(readError(e, t('photos.errors.loadDetail', 'Failed to load photo detail')));
    }
  }, [apiBasePath, geoAssets, onOpenAsset, t]);

  const assetTile = (asset: PhotoAsset, items: PhotoAsset[]) => (
    <div
      key={asset.id}
      data-photo-gallery-item={asset.id}
      onClick={() => onOpenAsset(asset, items)}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpenAsset(asset, items);
        }
      }}
      style={{
        padding: 0,
        border: 'none',
        borderRadius: 0,
        overflow: 'hidden',
        cursor: 'pointer',
        background: '#000',
        color: 'var(--text-primary)',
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
          <span style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
            <ImageIcon size={24} />
          </span>
        }
        style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'center', display: 'block' }}
      />
    </div>
  );

  const errorBanner = error ? (
    <div style={{ marginBottom: '12px', padding: '12px', borderRadius: '8px', color: '#fecaca', background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.25)' }}>
      {error}
    </div>
  ) : null;

  if (loading && !data) {
    return <PlacesEmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('photos.loading.photos', 'Loading photos...')} />;
  }

  if (activePlace) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {errorBanner}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <button onClick={() => setActivePlace(null)} className="ui-secondary-action" style={{ whiteSpace: 'nowrap' }}>
            <ArrowLeft size={16} />
            {t('photos.places.back', 'Back to places')}
          </button>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: '16px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0 }}>
              <MapPin size={17} style={{ flex: '0 0 auto' }} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{placeDisplayLabel(activePlace)}</span>
            </div>
            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>
              {t('photos.personView.photosCount', { count: activePlace.asset_count, defaultValue: '{{count}} photos' })}
            </div>
          </div>
        </div>
        {placeLoading && placeAssets.length === 0 ? (
          <PlacesEmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('photos.loading.photos', 'Loading photos...')} />
        ) : placeAssets.length === 0 ? (
          <PlacesEmptyState icon={<ImageIcon size={42} />} label={t('photos.empty.noPhotos', 'No photos indexed yet')} />
        ) : (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: gridColumns, gap: gridGap, margin: isMobile ? '0 -12px' : undefined }}>
              {placeAssets.map((asset) => assetTile(asset, placeAssets))}
            </div>
            {placeHasMore && (
              <div style={{ display: 'flex', justifyContent: 'center', padding: '8px 0' }}>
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {errorBanner}
      {!hasAnything ? (
        <PlacesEmptyState icon={<MapPin size={42} />} label={t('photos.places.empty', 'No photos with location info yet')} />
      ) : (
        <>
          {geoAssets.length > 0 && (
            <section
              className="glass"
              style={{
                borderRadius: isMobile ? 0 : '8px',
                overflow: 'hidden',
                height: isMobile ? 'min(46vh, 380px)' : 'min(52vh, 480px)',
                position: 'relative',
                margin: isMobile ? '0 -12px' : undefined,
              }}
            >
              <PhotoMap points={geoAssets} onOpenAsset={(assetId) => void openAssetById(assetId)} />
              <div
                style={{
                  position: 'absolute',
                  top: 10,
                  right: 10,
                  zIndex: 1000,
                  padding: '5px 10px',
                  borderRadius: '999px',
                  background: 'rgba(11,13,22,0.82)',
                  border: '1px solid rgba(255,255,255,0.14)',
                  color: 'var(--text-primary)',
                  fontSize: '11px',
                  fontWeight: 700,
                  pointerEvents: 'none',
                }}
              >
                {t('photos.places.geoCount', { count: data?.geo_asset_total ?? geoAssets.length, defaultValue: '{{count}} photos on map' })}
              </div>
            </section>
          )}

          {places.length > 0 && (
            <section>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', margin: '2px 2px 10px' }}>
                <strong style={{ fontSize: '13px' }}>{t('photos.places.title', 'Places')}</strong>
                <span style={{ color: 'var(--text-muted)', fontSize: '12px' }}>
                  {t('photos.places.count', { count: places.length, defaultValue: '{{count}} places' })}
                </span>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile
                    ? 'repeat(auto-fill, minmax(140px, 1fr))'
                    : 'repeat(auto-fill, minmax(180px, 1fr))',
                  gap: '10px',
                }}
              >
                {places.map((place) => {
                  const rangeLabel = placeDateRangeLabel(place);
                  const displayLabel = placeDisplayLabel(place);
                  return (
                    <button
                      key={place.key}
                      type="button"
                      onClick={() => setActivePlace(place)}
                      aria-label={displayLabel}
                      title={displayLabel}
                      style={{
                        position: 'relative',
                        padding: 0,
                        border: '1px solid rgba(255,255,255,0.08)',
                        borderRadius: '10px',
                        overflow: 'hidden',
                        cursor: 'pointer',
                        background: '#000',
                        color: '#fff',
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
                            <span style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                              <MapPin size={26} />
                            </span>
                          }
                          style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'center', display: 'block' }}
                        />
                      ) : (
                        <span style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                          <MapPin size={26} />
                        </span>
                      )}
                      <span
                        style={{
                          position: 'absolute',
                          left: 0,
                          right: 0,
                          bottom: 0,
                          padding: '22px 10px 9px',
                          background: 'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.78) 78%)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '2px',
                          minWidth: 0,
                        }}
                      >
                        <span style={{ fontSize: '13px', fontWeight: 800, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {displayLabel}
                        </span>
                        <span style={{ fontSize: '11px', color: 'rgba(255,255,255,0.72)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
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
