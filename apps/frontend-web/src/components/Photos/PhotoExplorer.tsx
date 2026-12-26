import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {  } from '../../lib/api';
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
import AlbumsView from './AlbumsView';
import type { PhotoSelectionActivationEvent } from './usePhotoMultiSelect';
import PhotoSelectionLayer from './PhotoSelectionLayer';
import PeopleWorkspace from './PeopleWorkspace';
import SimilarGroupsView from './SimilarGroupsView';
import PersonDetailView from './PersonDetailView';
import PhotoGalleryView from './PhotoGalleryView';
import PhotoNavigationHeader from './PhotoNavigationHeader';
import PhotoLightbox from './PhotoLightbox';
import PhotoTileMenu, { type PhotoTileMenuActions, type PhotoTileMenuTarget } from './PhotoTileMenu';
import { downloadPhoto } from './photoShared';
import { AlbumPickerModal } from './AlbumsView';
import { navigate } from '../../router';
import { explorerLink } from '../FileExplorer/utils/explorerUrl';
import { buildGalleryColumns } from './photoGallery';
import { subjectTarget, type PhotoSubject, type PhotoTab } from './photoRoute';
import { clusterAsPhotoPerson, personFaceIdLookup, type PhotoPerson } from './photoTypes';
import { PhotoGridContext, type PhotoGridContextValue } from './photoGridContext';
import { PhotoEventsContext, photoEventScope, usePhotoEvents } from './photoEvents';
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
import { usePhotoSelection } from './utils/usePhotoSelection';
import styles from './PhotoExplorer.module.css';

interface PhotoExplorerProps {
  onMenuClick?: () => void;
  /** A share's gallery, read through its token; the owner's library without one. */
  shareToken?: string;
  /**
   * The stream said to read everything again (`resync`): for a share's page, whose album may have
   * been renamed (code-leftovers-2026-12-20.md L13), or what it missed while the stream was down.
   */
  onReadAgain?: () => void;
}

const PhotoExplorer: React.FC<PhotoExplorerProps> = ({ onMenuClick, shareToken, onReadAgain }) => {
  const { t } = useTranslation();
  // Gallery column counts and avatar sizes: these pick what to draw, and a
  // landscape phone (844x390) wants the compact answer even though every
  // width test calls it a desktop.
  const isMobile = useIsCompact();
  const selectionToolbarAlignRight = !useIsMobile(BREAKPOINT.WIDE);
  const isSharedGallery = Boolean(shareToken);
  const canEditPeople = !isSharedGallery;
  const route = usePhotoRoute(isSharedGallery);
  const { tab, subject, navigationResetToken } = route;
  // 絞り込みの UI は <PhotoFilterBar> に出してあるが、値はここが持つ:
  // ペイロード生成 / SSE 差分の再判定 / イベント購読スコープが同じ値を読む。
  // 検索の入口は 1 本 (`POST {apiBase}/search`)。共有ギャラリーも同じ道を
  // 共有の根から読む (バックエンドは同じハンドラ、PhotoAccess)。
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
  const photoEventQuery = photoEventScope(tab, subject, selectedPersonIds, selectedClusterId);

  const photoEvents = usePhotoEventStream(shareToken, photoEventQuery);
  usePhotoEvents((batch) => {
    if (batch.resync) onReadAgain?.();
  }, photoEvents);
  const { people, clusters, loaded: peopleLoaded, reload: loadPeopleAndClusters } = usePhotoPeople(
    shareToken,
    photoEvents,
    setError,
  );
  const { assetCount: assetTotalCount, similarityEnabled } = usePhotoSummary(shareToken, photoEvents);
  const { groups: similarGroups, setGroups: setSimilarGroups, reload: reloadSimilarGroups } = useSimilarGroups(
    shareToken,
    photoEvents,
    setError,
  );
  const lightbox = usePhotoLightbox({
    shareToken,
    isShared: isSharedGallery,
    subject,
    hub: photoEvents,
    onError: setError,
  });
  const previewRegeneration = usePreviewRegeneration({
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
  const galleryScrollRef = useRef<HTMLElement | null>(null);

  const gallery = usePhotoGalleryList({
    shareToken,
    hub: photoEvents,
    search: tab === 'search',
    filters: filterValues,
    // The people view, the albums and the places tab draw lists of their own.
    enabled: subject === null && tab !== 'places' && tab !== 'albums',
    onError: setError,
  });
  const { reload: reloadGallery } = gallery;
  const unnamedClusters = clusters.filter((cluster) => !cluster.person_name);
  const summaryText = t(similarityEnabled === false ? 'photos.summaryWithoutSimilar' : 'photos.summary', {
    assetCount: assetTotalCount ?? gallery.items.length,
    peopleCount: people.length + unnamedClusters.length,
    groupCount: similarGroups.length,
  });

  const reloadAfterDuplicateDelete = useCallback(async () => {
    reloadGallery(LIVE_RELOAD);
    reloadSimilarGroups();
    await loadPeopleAndClusters();
  }, [reloadGallery, reloadSimilarGroups, loadPeopleAndClusters]);

  const openPhotoSubjectFromPreview = (personId: number | null, clusterId: number | null) => {
    const next: PhotoSubject | null = personId != null
      ? { kind: 'person', id: personId }
      : clusterId != null ? { kind: 'cluster', id: clusterId } : null;
    if (!next) return;
    lightbox.dismiss();
    route.openSubject(next, { replace: true });
  };

  const openPersonSubject = (next: PhotoSubject) => route.openSubject(next);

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
  // Picked photos belong to the tab and the person they were picked on.
  const selection = usePhotoSelection({
    enabled: canSelectPhotos,
    scrollRef: galleryScrollRef,
    scopeKey: `${tab} ${subject ? subjectTarget(subject) : ''}`,
  });

  const handleTabNavigation = (nextTab: PhotoTab) => {
    selection.clearSelection();
    selection.setPickerOpen(false);
    route.openTab(nextTab);
    window.requestAnimationFrame(() => {
      galleryScrollRef.current?.scrollTo({ top: 0, left: 0 });
    });
  };

  // For every tile (`PhotoTiles`); the handlers keep one identity so a memoized tile
  // re-renders only when its own state does.
  const activateTile = useEventCallback((
    event: PhotoSelectionActivationEvent,
    asset: PhotoAsset,
    items: PhotoAsset[],
    startMs: number | null = null,
  ) => selection.activateAsset(event, asset.id, () => lightbox.open(asset, items, startMs)));
  // A photo's right-click menu (photo-context-menu-2026-12-15.md): the photo, the list it was in, and the
  // photos its album row adds (the picked ones when it is one of them).
  const [tileMenu, setTileMenu] = useState<(PhotoTileMenuTarget & { items: PhotoAsset[]; startMs: number | null }) | null>(null);
  const [menuAlbumIds, setMenuAlbumIds] = useState<number[] | null>(null);
  const openTileMenu = useEventCallback((event: React.MouseEvent, asset: PhotoAsset, items: PhotoAsset[], startMs: number | null = null) => {
    event.preventDefault();
    setTileMenu({ x: event.clientX, y: event.clientY, asset, items, startMs });
  });
  const closeTileMenu = useCallback(() => setTileMenu(null), []);
  const tileMenuActions: PhotoTileMenuActions = {
    open: (asset) => lightbox.open(asset, tileMenu?.items ?? [asset], tileMenu?.startMs ?? null),
    download: downloadPhoto,
    ...(selection.enabled ? {
      toggleSelected: (asset: PhotoAsset) => selection.toggle(asset.id),
      isSelected: (asset: PhotoAsset) => selection.selectedIds.has(asset.id),
      selectedCount: selection.selectedIds.size,
      addToAlbum: (asset: PhotoAsset) => setMenuAlbumIds(
        selection.selectedIds.has(asset.id) ? Array.from(selection.selectedIds) : [asset.id],
      ),
    } : {}),
    ...(isSharedGallery ? {} : {
      showInExplorer: (asset: PhotoAsset) => navigate(explorerLink({ file: asset.file_uuid })),
    }),
    ...(previewRegeneration.regenerate && photoDerivativeGenerationEnabled ? {
      regeneratePreview: (asset: PhotoAsset) => { void previewRegeneration.regenerate?.(asset); },
    } : {}),
  };
  const photoGrid = useMemo<PhotoGridContextValue>(() => ({
    selectionMode: selection.mode,
    selectedIds: selection.selectedIds,
    activate: activateTile,
    openMenu: openTileMenu,
    derivativeGenerationEnabled: photoDerivativeGenerationEnabled,
    regeneratingIds: previewRegeneration.regeneratingIds,
    regenerate: previewRegeneration.regenerate,
  }), [activateTile, openTileMenu, photoDerivativeGenerationEnabled, previewRegeneration.regenerate, previewRegeneration.regeneratingIds, selection.mode, selection.selectedIds]);

  const header = (
    <PhotoNavigationHeader
      summary={summaryText}
      tab={tab}
      isShared={isSharedGallery}
      showSimilar={similarityEnabled !== false}
      onTab={handleTabNavigation}
      onMenuClick={onMenuClick}
      error={error}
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
        shareToken={shareToken}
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
                shareToken={shareToken}
                gridColumns={photoGridColumns}
                gridGap={photoGridGap}
                scrollRef={galleryScrollRef}
                onOpenPerson={openPersonView}
              />
            )}

            {tab === 'people' && (
              <PeopleWorkspace
                key={`people-${navigationResetToken}`}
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
                    shareToken={shareToken}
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
                enabled={similarityEnabled !== false}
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
                shareToken={shareToken}
                gridColumns={photoGridColumns}
                gridGap={photoGridGap}
                onOpenAsset={openFullPreview}
                selectionMode={selection.mode}
                selectedAssetIds={selection.selectedIds}
                onActivateAsset={(event, asset, items) => selection.activateAsset(
                  event,
                  asset.id,
                  () => openFullPreview(asset, items),
                )}
                onAssetMenu={openTileMenu}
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
          <PhotoSelectionLayer
            selection={selection}
            alignRight={selectionToolbarAlignRight}
            onAdded={route.openAlbum}
          />
          <PhotoLightbox
            lightbox={lightbox}
            shareToken={shareToken}
            onFaceSelect={openPhotoSubjectFromPreview}
            onFacesChanged={loadPeopleAndClusters}
          />
          {tileMenu && <PhotoTileMenu target={tileMenu} actions={tileMenuActions} onClose={closeTileMenu} />}
          <AlbumPickerModal
            open={menuAlbumIds !== null}
            assetIds={menuAlbumIds ?? []}
            onClose={() => setMenuAlbumIds(null)}
            onAdded={(album) => {
              setMenuAlbumIds(null);
              selection.clearSelection();
              route.openAlbum(album.id);
            }}
          />
        </div>
      </PhotoGridContext.Provider>
    </PhotoEventsContext.Provider>
  );
};

export default PhotoExplorer;
