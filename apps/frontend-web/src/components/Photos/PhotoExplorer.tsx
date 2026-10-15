import React, { useCallback, useMemo, useRef, useState } from 'react';
import { api, apiClient } from '../../lib/api';
import { useTranslation } from 'react-i18next';

import { CalendarDays, FolderOpen, Layers, Loader2, Trash2 } from 'lucide-react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useIsCompact } from '../../hooks/useIsCompact';
import OverlayScrollbar from '../common/OverlayScrollbar';
import { useOptionalConfig } from '../../contexts/ConfigContext';
import { readError } from './photoShared';
import type { PhotoAsset } from './photoShared';
import DuplicateDeleteModal from './DuplicateDeleteModal';
import EmptyState from './EmptyState';
import FaceThumbnailAvatar from './FaceThumbnailAvatar';
import InfiniteScrollSentinel from './InfiniteScrollSentinel';
import PlacesView from './PlacesView';
import MapAreaPicker from './MapAreaPicker';
import PhotoFilterBar from './PhotoFilterBar';
import type { PhotoFilterValues } from './PhotoFilterBar';
import AlbumsView, { AlbumPickerModal } from './AlbumsView';
import { usePhotoMultiSelect, type PhotoSelectionActivationEvent } from './usePhotoMultiSelect';
import PhotoSelectionToolbar from './PhotoSelectionToolbar';
import type { PhotoSelectionToolbarAction } from './PhotoSelectionToolbar';
import PeopleWorkspace from './PeopleWorkspace';
import { useGalleryZoom } from './utils/useGalleryZoom';
import { useDuplicateDelete } from './utils/useDuplicateDelete';
import { photoAssetsPage, usePagedPhotoQuery } from './utils/usePagedPhotoQuery';

import { PHOTO_PAGE_SIZE, buildGalleryColumns, buildPhotoSearchPayload, dateLabel, matchFrameMs, sortPhotoAssets, upsertPhotoAsset } from './photoGallery';
import type { AssetFilterSnapshot, PhotoSearchFilters } from './photoGallery';
import { subjectTarget, type PhotoSubject, type PhotoTab } from './photoRoute';

import type { PhotoPerson } from './photoTypes';
import { clusterAsPhotoPerson, personFaceIdLookup, visiblePhotoPersonName } from './photoTypes';
import { BREAKPOINT } from '../../theme/breakpoints';
import styles from './PhotoExplorer.module.css';
import useEventCallback from '../../hooks/useEventCallback';
import PhotoAssetTile from './PhotoAssetTile';
import PhotoNavigationHeader from './PhotoNavigationHeader';
import { PhotoGridContext, type PhotoGridContextValue } from './photoGridContext';
import { PhotoEventsContext, patchAssetIn, usePhotoAssetPatches, usePhotoEvents } from './photoEvents';
import { usePhotoEventStream } from './utils/usePhotoEventStream';
import { usePhotoLightbox } from './utils/usePhotoLightbox';
import { usePhotoRoute } from './utils/usePhotoRoute';
import { usePhotoPeople } from './utils/usePhotoPeople';
import { usePhotoSummary } from './utils/usePhotoSummary';
import { useSimilarGroups } from './utils/useSimilarGroups';
import { usePhotoCameras } from './utils/usePhotoCameras';
import PersonDetailView from './PersonDetailView';
import { usePreviewRegeneration } from './utils/usePreviewRegeneration';
import PhotoLightbox from './PhotoLightbox';

interface PhotoSearchResponse {
  assets?: PhotoAsset[];
  resolved_people?: PhotoPerson[];
  cluster_keys?: string[];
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
interface GallerySearchMeta {
  resolvedPeople: PhotoPerson[];
  degraded: string[];
}

/** A reload for a change made elsewhere: keep the loaded rows and the scroll position (PA-239). */
const LIVE_RELOAD = { keepLoaded: true, silent: true } as const;

interface PhotoExplorerProps {
  onMenuClick?: () => void;
  apiBase?: string;
  shareToken?: string;
}

const PhotoExplorer: React.FC<PhotoExplorerProps> = ({ onMenuClick, apiBase = api.fs('photos'), shareToken }) => {
  const { t, i18n } = useTranslation();
  // Gallery column counts and avatar sizes: these pick what to draw, and a
  // landscape phone (844x390) wants the compact answer even though every
  // width test calls it a desktop.
  const isMobile = useIsCompact();
  const selectionToolbarAlignRight = !useIsMobile(BREAKPOINT.WIDE);
  const apiBasePath = apiBase.replace(/\/$/, '');
  const isSharedGallery = Boolean(shareToken);
  const canEditPeople = !isSharedGallery;
  const route = usePhotoRoute(isSharedGallery);
  const { tab, subject, navigationResetToken } = route;
  const activePersonId = subject?.kind === 'person' ? subject.id : null;
  const activeClusterId = subject?.kind === 'cluster' ? subject.id : null;
  const locale = i18n.resolvedLanguage || i18n.language || undefined;
  const unknownDate = t('photos.unknown.date');
  const [mapPickerOpen, setMapPickerOpen] = useState(false);
  // 絞り込みの UI は <PhotoFilterBar> に出してあるが、値はここが持つ:
  // ペイロード生成 / SSE 差分の再判定 / イベント購読スコープが同じ値を読む。
  // 検索の入口は 1 本 (`POST {apiBase}/search`) で、共有ギャラリーにも同名の
  // public ルートがあるため、モードによる出し分けはもう無い。
  const [filterValues, setFilterValues] = useState<PhotoFilterValues>(() => ({
    query: '',
    camera: '',
    dateFrom: '',
    dateTo: '',
    gpsBounds: null,
    selectedPersonIds: [],
    personMatch: 'any',
    selectedClusterId: '',
    mediaType: '',
  }));
  const updateFilterValues = useCallback((patch: Partial<PhotoFilterValues>) => {
    setFilterValues((current) => ({ ...current, ...patch }));
  }, []);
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
  } = filterValues;
  const [error, setError] = useState<string | null>(null);
  const photoEventQuery = useMemo(() => {
    const params = new URLSearchParams();
    const inFocusedPeopleView = activePersonId !== null || activeClusterId !== null;
    params.set('tab', inFocusedPeopleView ? 'people' : tab);
    const personScope = activePersonId ?? (tab === 'search' && selectedPersonIds.length === 1 ? selectedPersonIds[0] : null);
    const clusterScope = activeClusterId ?? (tab === 'search' ? (selectedClusterId || null) : null);
    if (personScope !== null) params.set('person_id', String(personScope));
    if (clusterScope !== null) params.set('cluster_id', String(clusterScope));
    return params.toString();
  }, [activeClusterId, activePersonId, selectedClusterId, selectedPersonIds, tab]);

  const photoEvents = usePhotoEventStream(apiBasePath, photoEventQuery);
  const { people, clusters, loaded: peopleLoaded, reload: loadPeopleAndClusters } = usePhotoPeople(
    apiBasePath,
    photoEvents,
    setError,
  );
  const assetTotalCount = usePhotoSummary(apiBasePath, photoEvents);
  const { groups: similarGroups, setGroups: setSimilarGroups, reload: reloadSimilarGroups } = useSimilarGroups(
    apiBasePath,
    photoEvents,
    setError,
  );
  const cameraOptions = usePhotoCameras(apiBasePath, photoEvents);
  const lightbox = usePhotoLightbox({
    apiBasePath,
    isShared: isSharedGallery,
    subject,
    hub: photoEvents,
    onError: setError,
  });
  const previewRegeneration = usePreviewRegeneration({
    apiBasePath,
    enabled: !isSharedGallery,
    hub: photoEvents,
    onError: setError,
  });
  /** Albums, places and the grids: a video found by the search starts where it matched. */
  const openFullPreview = (asset: PhotoAsset, items: PhotoAsset[] = [asset]) => {
    // 検索タブだけ。他のタブの資産は同じ型を使い回しているだけで、
    // サーバーは `match_frame_ms` を載せていない。
    lightbox.open(asset, items, tab === 'search' ? matchFrameMs(asset) : null);
  };
  // With generation switched off every asset stays `pending` for good; that
  // is not "busy", so the badge below must not say so.
  const configContext = useOptionalConfig();
  const photoDerivativeGenerationEnabled = configContext?.config?.photo_derivative_generation_enabled ?? true;
  const [photoSelectionMode, setPhotoSelectionMode] = useState(false);
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<Set<number>>(() => new Set());
  const [albumPickerOpen, setAlbumPickerOpen] = useState(false);
  const galleryScrollRef = useRef<HTMLElement | null>(null);
  const translateSimilarityReason = (reason: string) => t(`photos.reasons.${reason}`, reason.replace(/_/g, ' '));

  // 検索タブの条件一式。他のタブ (タイムライン) は絞り込みを持たないので
  // null を渡し、ページだけのペイロードになる。
  const searchFilters = useMemo<PhotoSearchFilters | null>(() => (
    tab === 'search'
      ? {
        query,
        camera,
        dateFrom,
        dateTo,
        gpsBounds,
        selectedPersonIds,
        personMatch,
        selectedClusterId,
        mediaType,
      }
      : null
  ), [camera, dateFrom, dateTo, gpsBounds, mediaType, personMatch, query, selectedClusterId, selectedPersonIds, tab]);

  // タイムラインと検索の一覧。入口は 1 本で、`query` が空ならサーバーが
  // 時系列の SQL 経路に委譲するので、どちらもここを通る。キーはペイロード
  // そのものなので、再描画 (打鍵など) では読み直さない。
  const galleryPayload = useMemo(() => buildPhotoSearchPayload(searchFilters), [searchFilters]);
  // クエリがあるときの並びは融合 (CLIP / テキスト / 語彙の RRF) の成果物
  // なので、ページを後ろに継ぐだけ。空クエリのときだけ、日付見出しが単調に
  // なるよう captured_at/modified_at の同じ優先順で並べ直す。
  const galleryFusedOrder = typeof galleryPayload.query === 'string';
  const gallery = usePagedPhotoQuery<PhotoAsset, GallerySearchMeta>({
    key: `${apiBasePath} ${JSON.stringify(galleryPayload)}`,
    // The people view, the albums and the places tab draw lists of their own.
    enabled: activePersonId === null && activeClusterId === null && tab !== 'places' && tab !== 'albums',
    pageSize: PHOTO_PAGE_SIZE,
    fetchPage: async (offset, signal) => {
      const { data } = await apiClient.post<PhotoSearchResponse>(
        `${apiBasePath}/search`,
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
    merge: galleryFusedOrder ? undefined : (loaded, batch) => sortPhotoAssets([...loaded, ...batch]),
    onStart: () => setError(null),
    onError: (e) => setError(readError(
      e,
      galleryFusedOrder
        ? t('photos.errors.search')
        : t('photos.errors.loadAssets'),
    )),
  });
  const assets = gallery.items;
  const { reload: reloadGallery, setItems: setAssets } = gallery;
  const searchPeopleCandidates = tab === 'search' ? gallery.meta?.resolvedPeople ?? [] : [];
  // 直近の検索で落ちた retriever 名 ("clip" / "text" / "lexical")。
  const searchDegraded = gallery.meta?.degraded ?? [];
  const unnamedClusters = clusters.filter((cluster) => !cluster.person_name);
  const summaryText = t('photos.summary', {
    assetCount: assetTotalCount ?? assets.length,
    peopleCount: people.length + unnamedClusters.length,
    groupCount: similarGroups.length,
  });

  const reloadAfterDuplicateDelete = useCallback(async () => {
    reloadGallery(LIVE_RELOAD);
    reloadSimilarGroups();
    await loadPeopleAndClusters();
  }, [reloadGallery, reloadSimilarGroups, loadPeopleAndClusters]);

  const duplicateDelete = useDuplicateDelete({
    onGroupsChange: setSimilarGroups,
    onDeleted: reloadAfterDuplicateDelete,
    onError: setError,
    t,
  });

  // The selection belongs to the tab it was made on.
  const [selectionTab, setSelectionTab] = useState(tab);
  if (selectionTab !== tab) {
    setSelectionTab(tab);
    setPhotoSelectionMode(false);
    setSelectedPhotoIds(new Set());
    setAlbumPickerOpen(false);
  }

  const openPhotoSubjectFromPreview = (personId: number | null, clusterId: number | null) => {
    const next: PhotoSubject | null = personId != null
      ? { kind: 'person', id: personId }
      : clusterId != null ? { kind: 'cluster', id: clusterId } : null;
    if (!next) return;
    lightbox.dismiss();
    route.openSubject(next, { replace: true });
  };

  const openPersonSubject = (next: PhotoSubject) => {
    setPhotoSelectionMode(false);
    setSelectedPhotoIds(new Set());
    route.openSubject(next);
  };

  const openPersonView = (person: PhotoPerson) => {
    openPersonSubject({ kind: 'person', id: person.id });
  };

  const openClusterAssets = (clusterId: number) => {
    const cluster = clusters.find((candidate) => candidate.id === clusterId);
    if (cluster?.person_id) {
      const linkedPerson = people.find((person) => person.id === cluster.person_id);
      if (linkedPerson) {
        openPersonView(linkedPerson);
        return;
      }
    }
    openPersonSubject({ kind: 'cluster', id: clusterId });
  };

  const getPersonAvatarFaceId = useMemo(() => personFaceIdLookup(clusters), [clusters]);

  const focusPerson = useMemo(
    () => (subject?.kind === 'person' ? people.find((person) => person.id === subject.id) ?? null : null),
    [people, subject],
  );
  const focusCluster = useMemo(
    () => (subject?.kind === 'cluster' ? clusters.find((cluster) => cluster.id === subject.id) ?? null : null),
    [clusters, subject],
  );
  const focusRecord = useMemo(
    () => focusPerson ?? (focusCluster ? clusterAsPhotoPerson(focusCluster) : null),
    [focusCluster, focusPerson],
  );
  // A person's page waits for the people to be read; one that is not among
  // them then falls back to the people grid.
  const showPerson = subject !== null && (focusRecord !== null || !peopleLoaded);

  // 融合検索の並びはサーバーの成果物。SSE の差分で並べ替えない。
  const serverOrderedAssets = tab === 'search' && query.trim().length > 0;

  const assetFilterSnapshot = useMemo<AssetFilterSnapshot>(() => ({
    query: tab === 'search' ? query : '',
    camera: tab === 'search' ? camera : '',
    gpsBounds: tab === 'search' ? gpsBounds : null,
    dateFrom: tab === 'search' ? dateFrom : '',
    dateTo: tab === 'search' ? dateTo : '',
    selectedClusterId: tab === 'search' ? selectedClusterId : '',
    mediaType: tab === 'search' ? mediaType : '',
  }), [camera, dateFrom, dateTo, gpsBounds, mediaType, query, selectedClusterId, tab]);


  // The timeline and the search results. While hidden (a person is open,
  // another tab) a reload only marks them to be read again when they show.
  usePhotoEvents((batch) => {
    if (batch.anyDeleted) setAssets((prev) => prev.filter((asset) => !batch.isDeleted(asset)));
    const reload = batch.has('scan_completed')
      || batch.has('assets_moved')
      || batch.has('derivatives_invalidated')
      || batch.anyDeleted
      // Who is in a photo is not known here: a person filter has to ask again.
      || (batch.has('people_changed') && (selectedPersonIds.length > 0 || selectedClusterId !== ''))
      || (batch.changedAssetIds.size > 0 && selectedPersonIds.length > 0);
    // Read back as many as are loaded and swap them in once: reading only the
    // first page threw away what the user had scrolled through, and the
    // scroll position with it (PA-239).
    if (reload) {
      reloadGallery(LIVE_RELOAD);
      return;
    }
    if (batch.changedAssetIds.size === 0) return;
    void batch.details().then((details) => setAssets((prev) => {
      let next = prev;
      for (const [assetId, detail] of details) {
        if (detail === 'gone') next = next.filter((asset) => asset.id !== assetId);
        // 融合検索の並びはサーバーの成果物。その場で差し替えるだけで、並べ替えない。
        else if (serverOrderedAssets) next = next.map((asset) => (asset.id === assetId ? detail.asset : asset));
        else next = upsertPhotoAsset(next, detail.asset, assetFilterSnapshot);
      }
      return next;
    }));
  }, photoEvents);

  // A preview made again: the lists put the photo's new state in their row.
  usePhotoAssetPatches((patch) => {
    setAssets((prev) => patchAssetIn(prev, patch));
  }, photoEvents);

  const { zoom: galleryZoom } = useGalleryZoom({
    scrollRef: galleryScrollRef,
    // 人物の画面 (人物ごと) と通常ギャラリーは別の <main> を描くので、
    // 切り替わったらホイール / ピンチのリスナーを新しいノードに貼り直す。
    containerKey: showPerson && subject ? subjectTarget(subject) : 'gallery',
  });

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
  const photoGridColumns = buildGalleryColumns(isMobile ? 112 : 184, galleryZoom, isMobile ? 24 : 120, isMobile ? 180 : 340);
  const personGridColumns = buildGalleryColumns(isMobile ? 96 : 160, galleryZoom, isMobile ? 24 : 96, isMobile ? 160 : 300);
  // Keep the familiar card/avatar proportions while allowing the people list
  // to follow the same zoom gesture as photo grids.
  // Flexible tracks keep each card stable while the column count is unchanged;
  // crossing a zoom threshold snaps the whole row to the next column count.
  const peopleListGridColumns = buildGalleryColumns(isMobile ? 104 : 197, galleryZoom, isMobile ? 48 : 72, isMobile ? 180 : 300);
  const photoGridGap = isMobile ? '1px' : '3px';
  const peopleAvatarSize = isMobile ? 'min(62%, 156px)' : 'min(78%, 252px)';
  const canSelectPhotos = !isSharedGallery && (
    tab === 'timeline'
    || tab === 'search'
    || tab === 'similar'
    || tab === 'places'
    || (tab === 'people' && showPerson)
  );
  const photoSelection = usePhotoMultiSelect({
    enabled: canSelectPhotos,
    containerRef: galleryScrollRef,
    scrollRef: galleryScrollRef,
    selectionMode: photoSelectionMode,
    selectedIds: selectedPhotoIds,
    setSelectionMode: setPhotoSelectionMode,
    setSelectedIds: setSelectedPhotoIds,
  });

  const photoSelectionActions: PhotoSelectionToolbarAction[] = [{
    key: 'add-to-album',
    label: t('photos.albums.addSelected', {
      count: selectedPhotoIds.size,
    }),
    icon: <FolderOpen size={18} />,
    onClick: () => setAlbumPickerOpen(true),
    tone: 'accent',
  }];

  const photoSelectionToolbar = (
    <PhotoSelectionToolbar
      open={canSelectPhotos && photoSelectionMode}
      selectedCount={selectedPhotoIds.size}
      alignRight={selectionToolbarAlignRight}
      closeLabel={t('common.cancel')}
      onClose={photoSelection.clearSelection}
      actions={photoSelectionActions}
    />
  );

  const handleTabNavigation = (nextTab: PhotoTab) => {
    photoSelection.clearSelection();
    setAlbumPickerOpen(false);
    route.openTab(nextTab);
    window.requestAnimationFrame(() => {
      galleryScrollRef.current?.scrollTo({ top: 0, left: 0 });
    });
  };

  // Every tile reads these; the handlers keep one identity so a memoized tile
  // re-renders only when its own state does.
  const activateTile = useEventCallback((event: PhotoSelectionActivationEvent, asset: PhotoAsset, items: PhotoAsset[]) => (
    photoSelection.activateAsset(event, asset.id, () => openFullPreview(asset, items))
  ));
  const photoGrid = useMemo<PhotoGridContextValue>(() => ({
    selectionMode: photoSelectionMode,
    selectedIds: selectedPhotoIds,
    activate: activateTile,
    derivativeGenerationEnabled: photoDerivativeGenerationEnabled,
    regeneratingIds: previewRegeneration.regeneratingIds,
    regenerate: previewRegeneration.regenerate,
  }), [activateTile, photoDerivativeGenerationEnabled, photoSelectionMode, previewRegeneration.regenerate, previewRegeneration.regeneratingIds, selectedPhotoIds]);

  const searchPersonCandidateTile = (person: PhotoPerson) => {
    const faceId = getPersonAvatarFaceId(person);
    const personName = visiblePhotoPersonName(person);
    const accessibleName = personName || t('photos.unknown.face');
    return (
      <button
        key={person.id}
        type="button"
        onClick={() => openPersonView(person)}
        className={`glass ${styles.candidateTile}`}
        aria-label={accessibleName}
        title={accessibleName}
      >
        <FaceThumbnailAvatar faceId={faceId} label={accessibleName} size={52} apiBasePath={apiBasePath} />
        <span className={styles.candidateText}>
          <span className={`ui-text-ellipsis ${styles.candidateName}`}>
            {personName || '\u00a0'}
          </span>
          <span className={`ui-text-ellipsis ${styles.candidatePhotoCount}`}>
            {t('photos.personView.photosCount', { count: person.asset_count })}
          </span>
        </span>
      </button>
    );
  };

  const header = (
    <PhotoNavigationHeader
      summary={summaryText}
      tab={tab}
      isShared={isSharedGallery}
      onTab={handleTabNavigation}
      onMenuClick={onMenuClick}
      error={error}
    />
  );

  const albumPicker = (
    <AlbumPickerModal
      open={albumPickerOpen}
      apiBasePath={apiBasePath}
      assetIds={Array.from(selectedPhotoIds)}
      onClose={() => setAlbumPickerOpen(false)}
      onAdded={(album) => {
        setAlbumPickerOpen(false);
        photoSelection.clearSelection();
        route.openAlbum(album.id);
      }}
    />
  );

  let body: React.ReactNode;
  if (showPerson && subject) {
    body = (
      <PersonDetailView
        key={subjectTarget(subject)}
        subject={subject}
        person={focusRecord}
        cluster={focusCluster}
        people={people}
        apiBasePath={apiBasePath}
        canEdit={canEditPeople}
        gridColumns={personGridColumns}
        scrollRef={galleryScrollRef}
        faceIdOf={getPersonAvatarFaceId}
        onRetarget={route.retargetSubject}
        onPeopleReload={loadPeopleAndClusters}
        onError={setError}
      />
    );
  } else {
    body = (
      <>
        <div key="gallery" className={`photo-gallery-body ${styles.viewBody}`}>
          <main className={`photo-gallery-scroll ui-oscroll ${styles.viewScroll}`}
            ref={galleryScrollRef}
          >
            {tab === 'search' && (
              <>
                <PhotoFilterBar
                  values={filterValues}
                  onChange={updateFilterValues}
                  people={people}
                  cameraOptions={cameraOptions}
                  getAvatarFaceId={getPersonAvatarFaceId}
                  apiBasePath={apiBasePath}
                  onOpenMapPicker={() => setMapPickerOpen(true)}
                />
                {/* CLIP 側だけが落ちた回は、語彙・テキストの結果は出ている。
                    「何も出ない」ではなく「意味検索が今は効いていない」と言う。 */}
                {searchDegraded.includes('clip') && (
                  <div
                    role="status"
                    className={styles.degradedNotice}
                  >
                    {t('photos.search.degradedClip')}
                  </div>
                )}
              </>
            )}

            {tab === 'albums' && !isSharedGallery && (
              <AlbumsView
                key={`albums-${navigationResetToken}`}
                apiBasePath={apiBasePath}
                isMobile={isMobile}
                gridColumns={photoGridColumns}
                gridGap={photoGridGap}
                onOpenAsset={openFullPreview}
                selectionScrollRef={galleryScrollRef}
                selectionToolbarAlignRight={selectionToolbarAlignRight}
              />
            )}

            {tab === 'timeline' && (
              gallery.loading && assets.length === 0 ? (
                <EmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('photos.loading.photos')} />
              ) : groupedAssets.length === 0 && !gallery.hasMore ? (
                <EmptyState icon={<CalendarDays size={42} />} label={t('photos.empty.noPhotos')} />
              ) : (
                <div className={styles.timeline}>
                  {groupedAssets.map(([label, items]) => (
                    <section key={label}>
                      <div className={`photo-gallery-bar ${styles.dateBar}`}
                      >
                        <span className={styles.dateLabel}>{label}</span>
                        <span className={styles.dateCount}>
                          {t('photos.counts.items', { count: items.length })}
                        </span>
                      </div>
                      <div className={styles.photoGrid} style={{ gridTemplateColumns: photoGridColumns, gap: photoGridGap }}>
                        {items.map((asset) => <PhotoAssetTile key={asset.id} asset={asset} items={timelineAssets} />)}
                      </div>
                    </section>
                  ))}
                  {/* Kept while `has_more` even with nothing loaded: the server
                      can answer a page it filtered to nothing (PA-240). */}
                  <InfiniteScrollSentinel
                    active={gallery.hasMore && !gallery.loading}
                    loading={gallery.loadingMore}
                    observeKey={gallery.requestCount}
                    rootRef={galleryScrollRef}
                    onLoadMore={gallery.loadMore}
                  />
                </div>
              )
            )}

            {tab === 'search' && (
              <div className={styles.searchResults}>
                {searchPeopleCandidates.length > 0 && (
                  <section className={`glass ${styles.candidatesSection}`}>
                    <div className={styles.candidatesHeader}>
                      <strong className={styles.candidatesTitle}>{t('photos.search.peopleCandidates')}</strong>
                      <span className={styles.candidatesCount}>
                        {t('photos.counts.items', { count: searchPeopleCandidates.length })}
                      </span>
                    </div>
                    <div className={`photo-candidate-grid ${styles.candidateGrid}`}
                    >
                      {searchPeopleCandidates.map(searchPersonCandidateTile)}
                    </div>
                  </section>
                )}
                {gallery.loading && assets.length === 0 ? (
                  <EmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('photos.loading.photos')} />
                ) : (
                  <>
                    <div className={styles.photoGrid} style={{ gridTemplateColumns: photoGridColumns, gap: photoGridGap }}>
                      {assets.map((asset) => <PhotoAssetTile key={asset.id} asset={asset} items={assets} showMatch />)}
                    </div>
                    <InfiniteScrollSentinel
                      active={gallery.hasMore && !gallery.loading}
                      loading={gallery.loadingMore}
                      observeKey={gallery.requestCount}
                      rootRef={galleryScrollRef}
                      onLoadMore={gallery.loadMore}
                    />
                  </>
                )}
              </div>
            )}

            {tab === 'people' && (
              <PeopleWorkspace
                key={`people-${navigationResetToken}`}
                apiBasePath={apiBasePath}
                people={people}
                clusters={clusters}
                isMobile={isMobile}
                canEdit={canEditPeople}
                groupsAvailable={!isSharedGallery}
                gridTemplateColumns={peopleListGridColumns}
                avatarSize={peopleAvatarSize}
                renderFaceAvatar={(faceId, label, size) => (
                  <FaceThumbnailAvatar
                    faceId={faceId}
                    label={label}
                    size={size}
                    apiBasePath={apiBasePath}
                  />
                )}
                onPersonOpen={(personId) => openPersonSubject({ kind: 'person', id: personId })}
                onClusterOpen={openClusterAssets}
                onPeopleReload={loadPeopleAndClusters}
              />
            )}

            {tab === 'similar' && (
              <div className={styles.similarGroups}>
                {similarGroups.map((group) => {
                  const groupAssets = group.items.map((item) => item.asset);
                  return (
                    <section key={group.id} className={`glass ${styles.similarGroup}`}>
                      <div className={styles.similarGroupHeader}>
                        <div>
                          <strong>{translateSimilarityReason(group.reason)}</strong>
                          <span className={styles.similarScore}>
                            {typeof group.score === 'number' ? `${Math.round(group.score * 100)}%` : ''}
                          </span>
                        </div>
                        {!shareToken && (
                          <button onClick={() => duplicateDelete.open(group)} className="ui-secondary-action">
                            <Trash2 size={15} /> {t('photos.buttons.deleteDuplicates')}
                          </button>
                        )}
                      </div>
                      <div className={styles.photoGrid} style={{ gridTemplateColumns: photoGridColumns, gap: photoGridGap }}>
                        {group.items.map((item) => <PhotoAssetTile key={item.asset.id} asset={item.asset} items={groupAssets} />)}
                      </div>
                    </section>
                  );
                })}
                {similarGroups.length === 0 && <EmptyState icon={<Layers size={42} />} label={t('photos.empty.noSimilar')} />}
              </div>
            )}

            {tab === 'places' && !isSharedGallery && (
              <PlacesView
                key={`places-${navigationResetToken}`}
                apiBasePath={apiBasePath}
                gridColumns={photoGridColumns}
                gridGap={photoGridGap}
                onOpenAsset={openFullPreview}
                selectionMode={photoSelectionMode}
                selectedAssetIds={selectedPhotoIds}
                onActivateAsset={(event, asset, items) => photoSelection.activateAsset(
                  event,
                  asset.id,
                  () => openFullPreview(asset, items),
                )}
              />
            )}
          </main>
          <OverlayScrollbar targetRef={galleryScrollRef} />
        </div>

        <MapAreaPicker
          isOpen={mapPickerOpen}
          bounds={gpsBounds}
          apiBasePath={apiBasePath}
          onApply={(next) => {
            updateFilterValues({ gpsBounds: next });
            setMapPickerOpen(false);
          }}
          onClear={() => {
            updateFilterValues({ gpsBounds: null });
            setMapPickerOpen(false);
          }}
          onClose={() => setMapPickerOpen(false)}
        />
      </>
    );
  }

  return (
    <PhotoEventsContext.Provider value={photoEvents}>
      <PhotoGridContext.Provider value={photoGrid}>
        <div className={styles.view}>
          {header}
          {body}
          {photoSelectionToolbar}
          {!showPerson && (
            <DuplicateDeleteModal
              isOpen={!!duplicateDelete.group}
              group={duplicateDelete.group}
              keepIds={duplicateDelete.keepIds}
              deleting={duplicateDelete.deleting}
              onToggleKeep={duplicateDelete.toggleKeep}
              onClose={duplicateDelete.close}
              onConfirm={duplicateDelete.confirm}
            />
          )}
          {albumPicker}
          <PhotoLightbox
            lightbox={lightbox}
            apiBasePath={apiBasePath}
            shareToken={shareToken}
            onFaceSelect={openPhotoSubjectFromPreview}
            onFacesChanged={loadPeopleAndClusters}
          />
        </div>
      </PhotoGridContext.Provider>
    </PhotoEventsContext.Provider>
  );
};

export default PhotoExplorer;
