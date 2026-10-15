import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FolderOpen } from 'lucide-react';
import { api } from '../../lib/api';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useIsCompact } from '../../hooks/useIsCompact';
import useEventCallback from '../../hooks/useEventCallback';
import { useOptionalConfig } from '../../contexts/ConfigContext';
import { BREAKPOINT } from '../../theme/breakpoints';
import OverlayScrollbar from '../common/OverlayScrollbar';
import type { PhotoAsset } from './photoShared';
import FaceThumbnailAvatar from './FaceThumbnailAvatar';
import PlacesView from './PlacesView';
import type { PhotoFilterValues } from './PhotoFilterBar';
import AlbumsView, { AlbumPickerModal } from './AlbumsView';
import { usePhotoMultiSelect, type PhotoSelectionActivationEvent } from './usePhotoMultiSelect';
import PhotoSelectionToolbar from './PhotoSelectionToolbar';
import type { PhotoSelectionToolbarAction } from './PhotoSelectionToolbar';
import PeopleWorkspace from './PeopleWorkspace';
import SimilarGroupsView from './SimilarGroupsView';
import PersonDetailView from './PersonDetailView';
import PhotoGalleryView from './PhotoGalleryView';
import PhotoNavigationHeader from './PhotoNavigationHeader';
import PhotoLightbox from './PhotoLightbox';
import { buildGalleryColumns } from './photoGallery';
import { subjectTarget, type PhotoSubject, type PhotoTab } from './photoRoute';
import { clusterAsPhotoPerson, personFaceIdLookup, type PhotoPerson } from './photoTypes';
import { PhotoGridContext, type PhotoGridContextValue } from './photoGridContext';
import { PhotoEventsContext } from './photoEvents';
import { useGalleryZoom } from './utils/useGalleryZoom';
import { LIVE_RELOAD } from './utils/usePagedPhotoQuery';
import { usePhotoEventStream } from './utils/usePhotoEventStream';
import { usePhotoGalleryList } from './utils/usePhotoGalleryList';
import { usePhotoLightbox } from './utils/usePhotoLightbox';
import { usePhotoRoute } from './utils/usePhotoRoute';
import { usePhotoPeople } from './utils/usePhotoPeople';
import { usePhotoSummary } from './utils/usePhotoSummary';
import { useSimilarGroups } from './utils/useSimilarGroups';
import { usePreviewRegeneration } from './utils/usePreviewRegeneration';
import styles from './PhotoExplorer.module.css';

interface PhotoExplorerProps {
  onMenuClick?: () => void;
  apiBase?: string;
  shareToken?: string;
}

const PhotoExplorer: React.FC<PhotoExplorerProps> = ({ onMenuClick, apiBase = api.fs('photos'), shareToken }) => {
  const { t } = useTranslation();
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
  const { selectedPersonIds, selectedClusterId } = filterValues;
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
  /** The albums and places tabs open their photos here. */
  const openFullPreview = (asset: PhotoAsset, items: PhotoAsset[] = [asset]) => lightbox.open(asset, items);
  // With generation switched off every asset stays `pending` for good; that
  // is not "busy", so the badge below must not say so.
  const configContext = useOptionalConfig();
  const photoDerivativeGenerationEnabled = configContext?.config?.photo_derivative_generation_enabled ?? true;
  const [photoSelectionMode, setPhotoSelectionMode] = useState(false);
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<Set<number>>(() => new Set());
  const [albumPickerOpen, setAlbumPickerOpen] = useState(false);
  const galleryScrollRef = useRef<HTMLElement | null>(null);

  const gallery = usePhotoGalleryList({
    apiBasePath,
    hub: photoEvents,
    search: tab === 'search',
    filters: filterValues,
    // The people view, the albums and the places tab draw lists of their own.
    enabled: subject === null && tab !== 'places' && tab !== 'albums',
    onError: setError,
  });
  const { reload: reloadGallery } = gallery;
  const unnamedClusters = clusters.filter((cluster) => !cluster.person_name);
  const summaryText = t('photos.summary', {
    assetCount: assetTotalCount ?? gallery.items.length,
    peopleCount: people.length + unnamedClusters.length,
    groupCount: similarGroups.length,
  });

  const reloadAfterDuplicateDelete = useCallback(async () => {
    reloadGallery(LIVE_RELOAD);
    reloadSimilarGroups();
    await loadPeopleAndClusters();
  }, [reloadGallery, reloadSimilarGroups, loadPeopleAndClusters]);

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

  const { zoom: galleryZoom } = useGalleryZoom({
    scrollRef: galleryScrollRef,
    // 人物の画面 (人物ごと) と通常ギャラリーは別の <main> を描くので、
    // 切り替わったらホイール / ピンチのリスナーを新しいノードに貼り直す。
    containerKey: showPerson && subject ? subjectTarget(subject) : 'gallery',
  });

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
  const activateTile = useEventCallback((
    event: PhotoSelectionActivationEvent,
    asset: PhotoAsset,
    items: PhotoAsset[],
    startMs: number | null = null,
  ) => photoSelection.activateAsset(event, asset.id, () => lightbox.open(asset, items, startMs)));
  const photoGrid = useMemo<PhotoGridContextValue>(() => ({
    selectionMode: photoSelectionMode,
    selectedIds: selectedPhotoIds,
    activate: activateTile,
    derivativeGenerationEnabled: photoDerivativeGenerationEnabled,
    regeneratingIds: previewRegeneration.regeneratingIds,
    regenerate: previewRegeneration.regenerate,
  }), [activateTile, photoDerivativeGenerationEnabled, photoSelectionMode, previewRegeneration.regenerate, previewRegeneration.regeneratingIds, selectedPhotoIds]);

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

            {(tab === 'timeline' || tab === 'search') && (
              <PhotoGalleryView
                mode={tab}
                gallery={gallery}
                filters={filterValues}
                onFiltersChange={updateFilterValues}
                people={people}
                faceIdOf={getPersonAvatarFaceId}
                apiBasePath={apiBasePath}
                gridColumns={photoGridColumns}
                gridGap={photoGridGap}
                scrollRef={galleryScrollRef}
                onOpenPerson={openPersonView}
              />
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
              <SimilarGroupsView
                groups={similarGroups}
                onGroupsChange={setSimilarGroups}
                canDelete={!shareToken}
                gridColumns={photoGridColumns}
                gridGap={photoGridGap}
                onDeleted={reloadAfterDuplicateDelete}
                onError={setError}
              />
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
