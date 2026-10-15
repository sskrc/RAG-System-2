import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarDays, Loader2 } from 'lucide-react';
import EmptyState from './EmptyState';
import FaceThumbnailAvatar from './FaceThumbnailAvatar';
import InfiniteScrollSentinel from './InfiniteScrollSentinel';
import MapAreaPicker from './MapAreaPicker';
import PhotoAssetTile from './PhotoAssetTile';
import PhotoFilterBar, { type PhotoFilterValues } from './PhotoFilterBar';
import type { PhotoAsset } from './photoShared';
import { dateLabel } from './photoGallery';
import { visiblePhotoPersonName, type PhotoPerson } from './photoTypes';
import type { PhotoGalleryList } from './utils/usePhotoGalleryList';
import styles from './PhotoGalleryView.module.css';

interface PhotoGalleryViewProps {
  /** The timeline groups the photos by day; the search shows its filters, the people it found and the photos as ranked. */
  mode: 'timeline' | 'search';
  gallery: PhotoGalleryList;
  filters: PhotoFilterValues;
  onFiltersChange: (patch: Partial<PhotoFilterValues>) => void;
  people: PhotoPerson[];
  faceIdOf: (person: PhotoPerson) => number | null;
  apiBasePath: string;
  gridColumns: string;
  gridGap: string;
  scrollRef: React.RefObject<HTMLElement | null>;
  onOpenPerson: (person: PhotoPerson) => void;
}

/** The timeline tab and the search tab: the same list, drawn by day or by rank. */
const PhotoGalleryView: React.FC<PhotoGalleryViewProps> = ({
  mode,
  gallery,
  filters,
  onFiltersChange,
  people,
  faceIdOf,
  apiBasePath,
  gridColumns,
  gridGap,
  scrollRef,
  onOpenPerson,
}) => {
  const { t, i18n } = useTranslation();
  const [mapPickerOpen, setMapPickerOpen] = useState(false);
  const assets = gallery.items;
  const locale = i18n.resolvedLanguage || i18n.language || undefined;
  const unknownDate = t('photos.unknown.date');

  const groupedAssets = useMemo(() => {
    const groups = new Map<string, PhotoAsset[]>();
    for (const asset of assets) {
      const label = dateLabel(asset, locale, unknownDate);
      const group = groups.get(label) || [];
      group.push(asset);
      groups.set(label, group);
    }
    return Array.from(groups.entries());
  }, [assets, locale, unknownDate]);
  const timelineAssets = useMemo(() => groupedAssets.flatMap(([, items]) => items), [groupedAssets]);

  const sentinel = (
    <InfiniteScrollSentinel
      active={gallery.hasMore && !gallery.loading}
      loading={gallery.loadingMore}
      observeKey={gallery.requestCount}
      rootRef={scrollRef}
      onLoadMore={gallery.loadMore}
    />
  );
  const loadingState = (
    <EmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('photos.loading.photos')} />
  );

  if (mode === 'timeline') {
    if (gallery.loading && assets.length === 0) return loadingState;
    if (groupedAssets.length === 0 && !gallery.hasMore) {
      return <EmptyState icon={<CalendarDays size={42} />} label={t('photos.empty.noPhotos')} />;
    }
    return (
      <div className={styles.timeline}>
        {groupedAssets.map(([label, items]) => (
          <section key={label}>
            <div className={`photo-gallery-bar ${styles.dateBar}`}>
              <span className={styles.dateLabel}>{label}</span>
              <span className={styles.dateCount}>
                {t('photos.counts.items', { count: items.length })}
              </span>
            </div>
            <div className={styles.photoGrid} style={{ gridTemplateColumns: gridColumns, gap: gridGap }}>
              {items.map((asset) => <PhotoAssetTile key={asset.id} asset={asset} items={timelineAssets} />)}
            </div>
          </section>
        ))}
        {/* Kept while `has_more` even with nothing loaded: the server
            can answer a page it filtered to nothing (PA-240). */}
        {sentinel}
      </div>
    );
  }

  const candidates = gallery.meta?.resolvedPeople ?? [];
  // 直近の検索で落ちた retriever 名 ("clip" / "text" / "lexical")。
  const degraded = gallery.meta?.degraded ?? [];

  return (
    <>
      <PhotoFilterBar
        values={filters}
        onChange={onFiltersChange}
        people={people}
        getAvatarFaceId={faceIdOf}
        apiBasePath={apiBasePath}
        onOpenMapPicker={() => setMapPickerOpen(true)}
      />
      {/* CLIP 側だけが落ちた回は、語彙・テキストの結果は出ている。
          「何も出ない」ではなく「意味検索が今は効いていない」と言う。 */}
      {degraded.includes('clip') && (
        <div role="status" className={styles.degradedNotice}>
          {t('photos.search.degradedClip')}
        </div>
      )}

      <div className={styles.searchResults}>
        {candidates.length > 0 && (
          <section className={`glass ${styles.candidatesSection}`}>
            <div className={styles.candidatesHeader}>
              <strong className={styles.candidatesTitle}>{t('photos.search.peopleCandidates')}</strong>
              <span className={styles.candidatesCount}>
                {t('photos.counts.items', { count: candidates.length })}
              </span>
            </div>
            <div className={`photo-candidate-grid ${styles.candidateGrid}`}>
              {candidates.map((person) => {
                const personName = visiblePhotoPersonName(person);
                const accessibleName = personName || t('photos.unknown.face');
                return (
                  <button
                    key={person.id}
                    type="button"
                    onClick={() => onOpenPerson(person)}
                    className={`glass ${styles.candidateTile}`}
                    aria-label={accessibleName}
                    title={accessibleName}
                  >
                    <FaceThumbnailAvatar faceId={faceIdOf(person)} label={accessibleName} size={52} apiBasePath={apiBasePath} />
                    <span className={styles.candidateText}>
                      <span className={`ui-text-ellipsis ${styles.candidateName}`}>
                        {personName || ' '}
                      </span>
                      <span className={`ui-text-ellipsis ${styles.candidatePhotoCount}`}>
                        {t('photos.personView.photosCount', { count: person.asset_count })}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}
        {gallery.loading && assets.length === 0 ? loadingState : (
          <>
            <div className={styles.photoGrid} style={{ gridTemplateColumns: gridColumns, gap: gridGap }}>
              {assets.map((asset) => <PhotoAssetTile key={asset.id} asset={asset} items={assets} showMatch />)}
            </div>
            {sentinel}
          </>
        )}
      </div>

      <MapAreaPicker
        isOpen={mapPickerOpen}
        bounds={filters.gpsBounds}
        apiBasePath={apiBasePath}
        onApply={(next) => {
          onFiltersChange({ gpsBounds: next });
          setMapPickerOpen(false);
        }}
        onClear={() => {
          onFiltersChange({ gpsBounds: null });
          setMapPickerOpen(false);
        }}
        onClose={() => setMapPickerOpen(false)}
      />
    </>
  );
};

export default PhotoGalleryView;
