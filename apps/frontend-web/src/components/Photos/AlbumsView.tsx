import React, { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { apiClient, apiUrl, isApiError, routes } from '../../lib/api';
import { watchUserNews } from '../../lib/userNews';
import { usePhotoEvents } from './photoEvents';
import { useTranslation } from 'react-i18next';
import {
  Check,
  Edit3,
  Image as ImageIcon,
  ImagePlus,
  Images,
  Loader2,
  Plus,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import { galleryThumbnailUrl, isAlbumPhotoNotWritable, readError } from './photoShared';
import type { PhotoAsset } from './photoShared';
import { SmartThumbnailImage, VideoDurationBadge } from './PhotoThumbnails';
import { getAlbumIdFromUrl, setAlbumIdInUrl } from './albumShared';
import { useHistoryPop } from '../../router';
import { usePhotoMultiSelect } from './usePhotoMultiSelect';
import PhotoSelectionToolbar from './PhotoSelectionToolbar';
import PhotoTileMenu, { type PhotoTileMenuTarget } from './PhotoTileMenu';
import { downloadPhoto } from './photoShared';
import { navigate } from '../../router';
import { explorerLink } from '../FileExplorer/utils/explorerUrl';
import AlbumShareModal from './AlbumShareModal';
import { LIVE_RELOAD, photoAssetsPage, usePagedPhotoQuery } from './utils/usePagedPhotoQuery';
import { isImeComposing } from '../../utils/ime';
import styles from './AlbumsView.module.css';
import { useModalLayer } from '../../hooks/useModalLayer';

export interface PhotoAlbum {
  id: number;
  owner_uid: number;
  title: string;
  description?: string | null;
  cover_asset_id?: number | null;
  cover_asset?: PhotoAsset | null;
  item_count: number;
  created_at: number;
  updated_at: number;
}

interface PhotoAlbumListResponse {
  albums?: PhotoAlbum[];
  next_offset?: number;
  has_more?: boolean;
}

interface PhotoAlbumDetailResponse {
  album: PhotoAlbum;
  assets?: PhotoAsset[];
  next_offset?: number;
  has_more?: boolean;
}

interface AlbumsViewProps {
  isMobile: boolean;
  gridColumns: string;
  gridGap: string;
  onOpenAsset: (asset: PhotoAsset, items: PhotoAsset[]) => void;
  selectionScrollRef?: React.RefObject<HTMLElement | null>;
  selectionToolbarAlignRight: boolean;
}

interface AlbumPickerModalProps {
  open: boolean;
  assetIds: number[];
  onClose: () => void;
  onAdded: (album: PhotoAlbum) => void;
}

const ALBUM_PAGE_SIZE = 200;

const normalizeAlbums = (value: unknown): PhotoAlbum[] => (
  Array.isArray(value) ? value as PhotoAlbum[] : []
);

const AlbumCover: React.FC<{
  album: PhotoAlbum;
  height?: string | number;
}> = ({ album, height = '100%' }) => (
  // The cover slot is the floor a photo sits on, so it keeps the fixed
  // `--media-ground` rather than a chrome surface that inverts.
  <div className={styles.cover} style={{ height }}>
    {album.cover_asset ? (
      <>
        <SmartThumbnailImage
          src={galleryThumbnailUrl(album.cover_asset)}
          alt=""
          fallback={<ImageIcon size={30} color="var(--text-muted)" />}
          className={styles.coverImage}
        />
        <VideoDurationBadge
          mediaType={album.cover_asset.media_type}
          durationMs={album.cover_asset.duration_ms}
        />
      </>
    ) : (
      <span className="status-pane">
        <Images size={36} />
      </span>
    )}
  </div>
);

export const AlbumPickerModal: React.FC<AlbumPickerModalProps> = ({
  open,
  assetIds,
  onClose,
  onAdded,
}) => {
  const { t } = useTranslation();
  const modalLayerRef = useModalLayer('all', { onEscape: onClose });
  const [albums, setAlbums] = useState<PhotoAlbum[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | 'new' | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Held from the first Enter to the answer: a second Enter before the
  // re-render that disables the button made a second album (PA-282).
  const creatingRef = useRef(false);

  const loadAlbums = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await apiClient.get<PhotoAlbumListResponse>(apiUrl(routes.photoAlbums), {
        params: { limit: 200 },
      });
      setAlbums(normalizeAlbums(data?.albums));
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.load')));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (!open) return;
    setNewTitle('');
    void loadAlbums();
  }, [loadAlbums, open]);

  if (!open) return null;

  const addToAlbum = async (album: PhotoAlbum) => {
    setBusyId(album.id);
    setError(null);
    try {
      await apiClient.post(apiUrl(routes.photoAlbumItems, { id: album.id }), { asset_ids: assetIds });
      onAdded({ ...album, item_count: album.item_count + assetIds.length });
    } catch (requestError: unknown) {
      setError(isAlbumPhotoNotWritable(requestError)
        ? t('photos.albums.errors.addNotWritable')
        : readError(requestError, t('photos.albums.errors.add')));
    } finally {
      setBusyId(null);
    }
  };

  const createAndAdd = async () => {
    const title = newTitle.trim();
    if (!title || busyId != null || creatingRef.current) return;
    creatingRef.current = true;
    setBusyId('new');
    setError(null);
    try {
      const { data: album } = await apiClient.post<PhotoAlbum>(apiUrl(routes.photoAlbums), { title });
      await apiClient.post(apiUrl(routes.photoAlbumItems, { id: album.id }), { asset_ids: assetIds });
      onAdded({ ...album, item_count: assetIds.length });
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.create')));
    } finally {
      creatingRef.current = false;
      setBusyId(null);
    }
  };

  return (
    <div
      ref={modalLayerRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('photos.albums.addToAlbum')}
      className={styles.pickerBackdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className={`glass ${styles.pickerDialog}`}>
        <header className={styles.pickerHeader}>
          <div>
            <strong className={styles.pickerTitle}>{t('photos.albums.addToAlbum')}</strong>
            <div className={styles.pickerSelectedCount}>
              {t('photos.albums.selectedCount', { count: assetIds.length })}
            </div>
          </div>
          <button type="button" onClick={onClose} className="ui-secondary-action" aria-label={t('common.close')}>
            <X size={17} />
          </button>
        </header>

        <div className={styles.pickerCreateRow}>
          <input
            className={`glass-input ${styles.pickerNewTitle}`}
            value={newTitle}
            maxLength={100}
            placeholder={t('photos.albums.newTitle')}
            onChange={(event) => setNewTitle(event.target.value)}
            onKeyDown={(event) => {
              // The Enter that confirms a conversion is not "create" (PA-282).
              if (event.key === 'Enter' && !isImeComposing(event)) {
                event.preventDefault();
                void createAndAdd();
              }
            }}
          />
          <button
            type="button"
            className="ui-primary-action"
            disabled={!newTitle.trim() || busyId != null}
            onClick={() => void createAndAdd()}
          >
            {busyId === 'new' ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
            {t('photos.albums.create')}
          </button>
        </div>

        {error && <div className={styles.pickerError}>{error}</div>}
        <div className={styles.pickerList}>
          {loading && <div className={styles.pickerLoading}><Loader2 size={20} className="animate-spin" /></div>}
          {!loading && albums.map((album) => (
            <button
              type="button"
              key={album.id}
              onClick={() => void addToAlbum(album)}
              disabled={busyId != null}
              className={styles.pickerAlbumRow}
            >
              <div className={styles.pickerCover}>
                <AlbumCover album={album} />
              </div>
              <span className={styles.pickerAlbumText}>
              <strong className={styles.albumTitle}>{album.title}</strong>
                <span className={styles.pickerItemCount}>
                  {t('photos.albums.itemCount', { count: album.item_count })}
                </span>
              </span>
              {busyId === album.id ? <Loader2 size={18} className="animate-spin" /> : <Plus size={18} />}
            </button>
          ))}
          {!loading && albums.length === 0 && (
            <div className={styles.pickerEmpty}>
              {t('photos.albums.empty')}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

const AlbumsView: React.FC<AlbumsViewProps> = ({
  isMobile,
  gridColumns,
  gridGap,
  onOpenAsset,
  selectionScrollRef,
  selectionToolbarAlignRight,
}) => {
  const { t } = useTranslation();
  const [albums, setAlbums] = useState<PhotoAlbum[]>([]);
  const [activeAlbumId, setActiveAlbumId] = useState<number | null>(() => getAlbumIdFromUrl());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [descriptionDraft, setDescriptionDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [tileMenu, setTileMenu] = useState<PhotoTileMenuTarget | null>(null);
  const selectionContainerRef = useRef<HTMLDivElement | null>(null);
  const albumSelection = usePhotoMultiSelect({
    enabled: activeAlbumId != null,
    containerRef: selectionContainerRef,
    scrollRef: selectionScrollRef ?? selectionContainerRef,
    selectionMode,
    selectedIds,
    setSelectionMode,
    setSelectedIds,
  });

  /** `silent`: read again because of a change elsewhere, without the spinner, and a failure says nothing. */
  const loadAlbums = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const { data } = await apiClient.get<PhotoAlbumListResponse>(apiUrl(routes.photoAlbums), {
        params: { limit: 200 },
      });
      setAlbums(normalizeAlbums(data?.albums));
    } catch (requestError: unknown) {
      if (!silent) setError(readError(requestError, t('photos.albums.errors.load')));
    } finally {
      if (!silent) setLoading(false);
    }
  }, [t]);

  // The open album's photos (PA-281). The offset of the next page was taken
  // from a closure that went stale between renders, removing photos did not
  // move it back (so the next page skipped as many), a second "Load more"
  // before the first answered appended the same page twice, and a slow page
  // of the album closed before landed in the next one opened.
  const albumQuery = usePagedPhotoQuery<PhotoAsset, PhotoAlbum>({
    key: activeAlbumId != null ? `album:${activeAlbumId}` : null,
    clearOnKeyChange: true,
    pageSize: ALBUM_PAGE_SIZE,
    fetchPage: async (offset, signal) => {
      const { data } = await apiClient.get<PhotoAlbumDetailResponse>(apiUrl(routes.photoAlbum, { id: activeAlbumId ?? '' }), {
        params: { limit: ALBUM_PAGE_SIZE, offset },
        signal,
      });
      return { ...photoAssetsPage(data, offset), meta: data.album };
    },
    onStart: () => setError(null),
    onError: (requestError, phase) => {
      // Deleted elsewhere while open (live-sync-photos-2026-12-15.md P7): it closes, with no error.
      if (phase === 'reload' && isApiError(requestError) && requestError.status === 404) {
        setActiveAlbumId(null);
        setAlbumIdInUrl(null);
        return;
      }
      setError(readError(requestError, t('photos.albums.errors.loadDetail')));
      if (phase === 'open') {
        setActiveAlbumId(null);
        setAlbumIdInUrl(null);
      }
    },
  });
  const album = albumQuery.meta;
  const assets = albumQuery.items;

  useEffect(() => {
    void loadAlbums();
  }, [loadAlbums]);

  // The user's albums changed on another screen (made, renamed, deleted, photos put in or taken
  // out, by them or by the chat), or a photo went: the list and the open album are read again,
  // keeping what is loaded (live-sync-photos-2026-12-15.md P7).
  const albumsChanged = useEffectEvent(() => {
    void loadAlbums(true);
    if (activeAlbumId != null) albumQuery.reload(LIVE_RELOAD);
  });
  useEffect(() => watchUserNews({
    onItem: (item) => {
      if (item.type === 'photos' && item.change === 'albums') albumsChanged();
    },
    onResync: () => albumsChanged(),
  }), []);
  usePhotoEvents((batch) => {
    if (!batch.anyDeleted && !batch.resync && !batch.has('assets_moved')) return;
    void loadAlbums(true);
    if (activeAlbumId != null) albumQuery.reload(LIVE_RELOAD);
  });

  useHistoryPop(() => setActiveAlbumId(getAlbumIdFromUrl()));

  const openAlbum = (albumId: number) => {
    albumSelection.clearSelection();
    setActiveAlbumId(albumId);
    setAlbumIdInUrl(albumId, true);
  };

  const closeAlbum = () => {
    setActiveAlbumId(null);
    setEditing(false);
    setShareOpen(false);
    albumSelection.clearSelection();
    setAlbumIdInUrl(null);
    void loadAlbums();
  };

  const createAlbum = async () => {
    const title = newTitle.trim();
    if (!title) return;
    setSaving(true);
    setError(null);
    try {
      const { data } = await apiClient.post<PhotoAlbum>(apiUrl(routes.photoAlbums), {
        title,
        description: newDescription.trim(),
      });
      setAlbums((current) => [data, ...current]);
      setNewTitle('');
      setNewDescription('');
      setCreateOpen(false);
      openAlbum(data.id);
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.create')));
    } finally {
      setSaving(false);
    }
  };

  const startEditing = () => {
    if (!album) return;
    setTitleDraft(album.title);
    setDescriptionDraft(album.description ?? '');
    setEditing(true);
  };

  const saveAlbum = async () => {
    if (!album || !titleDraft.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const { data } = await apiClient.patch<PhotoAlbum>(apiUrl(routes.photoAlbum, { id: album.id }), {
        title: titleDraft.trim(),
        description: descriptionDraft.trim(),
      });
      albumQuery.setMeta(data);
      setEditing(false);
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.update')));
    } finally {
      setSaving(false);
    }
  };

  const deleteAlbum = async () => {
    if (!album) return;
    if (!window.confirm(t('photos.albums.confirmDelete', { title: album.title, count: album.item_count }))) return;
    setSaving(true);
    try {
      await apiClient.delete(apiUrl(routes.photoAlbum, { id: album.id }));
      closeAlbum();
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.delete')));
    } finally {
      setSaving(false);
    }
  };

  // The picked photos, or the ones a right-click names (photo-context-menu-2026-12-15.md).
  const removeAssets = async (ids: ReadonlySet<number>) => {
    if (!album || ids.size === 0) return;
    setSaving(true);
    setError(null);
    try {
      const removedIds = new Set(ids);
      const { data } = await apiClient.delete<{ album: PhotoAlbum; changed_count: number }>(
        apiUrl(routes.photoAlbumItems, { id: album.id }),
        { data: { asset_ids: Array.from(removedIds) } },
      );
      albumQuery.setMeta(data.album);
      albumQuery.setItems((items) => items.filter((asset) => !removedIds.has(asset.id)));
      // The removed rows were all loaded, so all before `next_offset`: the
      // next page starts that many rows earlier.
      const removed = typeof data.changed_count === 'number'
        ? data.changed_count
        : assets.filter((asset) => removedIds.has(asset.id)).length;
      albumQuery.shiftNextOffset(-removed);
      albumSelection.clearSelection();
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.remove')));
    } finally {
      setSaving(false);
    }
  };

  const removeSelected = () => removeAssets(selectedIds);

  const setCover = async (assetId: number | undefined = selectedIds.size === 1 ? Array.from(selectedIds)[0] : undefined) => {
    if (!album || assetId === undefined) return;
    setSaving(true);
    setError(null);
    try {
      const { data } = await apiClient.put<PhotoAlbum>(apiUrl(routes.photoAlbumCover, { id: album.id }), {
        asset_id: assetId,
      });
      albumQuery.setMeta(data);
      albumSelection.clearSelection();
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.cover')));
    } finally {
      setSaving(false);
    }
  };

  if (activeAlbumId != null) {
    return (
      <div className={`albums-section ${styles.detailView}`} ref={selectionContainerRef}>
        {error && <div className={styles.errorBanner}>{error}</div>}
        {albumQuery.loading && !album && <div className={styles.pageLoading}><Loader2 size={24} className="animate-spin" /></div>}

        {album && (
          <>
            <section
              className={`glass albums-detail-card ${styles.detailCard}`}
            >
              <div className={styles.detailCover}>
                <AlbumCover album={album} />
              </div>

              {editing ? (
                <div className={`albums-cover-slot ${styles.editForm}`}>
                  <input className="glass-input" maxLength={100} value={titleDraft} onChange={(event) => setTitleDraft(event.target.value)} />
                  <textarea className="glass-input" maxLength={1000} rows={isMobile ? 2 : 3} value={descriptionDraft} onChange={(event) => setDescriptionDraft(event.target.value)} />
                  <div className={styles.editActions}>
                    <button type="button" className="ui-primary-action" onClick={() => void saveAlbum()} disabled={saving || !titleDraft.trim()}>
                      {saving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
                      {t('common.save')}
                    </button>
                    <button type="button" className="ui-secondary-action" onClick={() => setEditing(false)}>
                      <X size={16} /> {t('common.cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className={`albums-cover-slot ${styles.detailInfo}`}>
                  <h3 className={styles.detailTitle}>{album.title}</h3>
                  <div className={styles.detailItemCount}>
                    {t('photos.albums.itemCount', { count: album.item_count })}
                  </div>
                  {album.description && (
                    <p className={styles.detailDescription}>
                      {album.description}
                    </p>
                  )}
                  <div className={styles.detailActions}>
                    <button type="button" className="ui-secondary-action" onClick={() => setShareOpen(true)}>
                      <Share2 size={16} /> {t('photos.albums.share')}
                    </button>
                    <button type="button" className="ui-secondary-action" onClick={startEditing}>
                      <Edit3 size={16} /> {t('common.edit')}
                    </button>
                    <button type="button" className="ui-secondary-action" onClick={() => void deleteAlbum()} disabled={saving}>
                      <Trash2 size={16} /> {t('common.delete')}
                    </button>
                  </div>
                </div>
              )}
            </section>

            <AlbumShareModal
              open={shareOpen}
              album={album}
              onClose={() => setShareOpen(false)}
            />

            <div className={styles.photoGrid} style={{ gridTemplateColumns: gridColumns, gap: gridGap }}>
              {assets.map((asset) => {
                const selected = selectedIds.has(asset.id);
                return (
                  <button
                    type="button"
                    key={asset.id}
                    data-file-id={asset.id}
                    data-file-check={selectionMode ? 'true' : undefined}
                    onClick={(event) => albumSelection.activateAsset(
                      event,
                      asset.id,
                      () => onOpenAsset(asset, assets),
                    )}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setTileMenu({ x: event.clientX, y: event.clientY, asset });
                    }}
                    aria-pressed={selectionMode ? selected : undefined}
                    title={asset.filename}
                    className={`${styles.photoTile} ${selected ? styles.photoTileSelected : styles.photoTileUnselected}`}
                  >
                    <SmartThumbnailImage
                      src={galleryThumbnailUrl(asset)}
                      alt=""
                      fallback={<ImageIcon size={24} color="var(--text-muted)" />}
                      className={styles.photoTileImage}
                    />
                    <VideoDurationBadge mediaType={asset.media_type} durationMs={asset.duration_ms} />
                    {/* Drawn on the thumbnail: plate, ring and glyph all come from
                        the on-media family, which is identical in every theme.
                        The selected fill is a solid, so it stays as it is. */}
                    {selectionMode && (
                      <span className={`${styles.selectionCheck} ${selected ? styles.selectionCheckSelected : styles.selectionCheckUnselected}`}>
                        {selected && <Check size={15} strokeWidth={3} />}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {assets.length === 0 && !albumQuery.loading && !albumQuery.hasMore && (
              <div className={styles.noPhotos}>
                <Images size={42} className={styles.noPhotosIcon} />
                <div>{t('photos.albums.noPhotos')}</div>
              </div>
            )}
            {albumQuery.hasMore && (
              <button type="button" className={`ui-secondary-action ${styles.loadMoreButton}`} disabled={albumQuery.loadingMore || albumQuery.loading} onClick={albumQuery.loadMore}>
                {albumQuery.loadingMore && <Loader2 size={16} className="animate-spin" />}
                {t('photos.albums.loadMore')}
              </button>
            )}
            {tileMenu && (
              <PhotoTileMenu
                target={tileMenu}
                onClose={() => setTileMenu(null)}
                actions={{
                  open: (asset) => onOpenAsset(asset, assets),
                  toggleSelected: (asset) => albumSelection.activateAsset(
                    { shiftKey: false, ctrlKey: true, metaKey: false, preventDefault: () => undefined, stopPropagation: () => undefined },
                    asset.id,
                    () => undefined,
                  ),
                  isSelected: (asset) => selectedIds.has(asset.id),
                  setAlbumCover: (asset) => { void setCover(asset.id); },
                  // The picked ones when the photo is one of them, as the toolbar's button does.
                  removeFromAlbum: (asset) => { void removeAssets(selectedIds.has(asset.id) ? selectedIds : new Set([asset.id])); },
                  showInExplorer: (asset) => navigate(explorerLink({ file: asset.file_uuid })),
                  download: downloadPhoto,
                }}
              />
            )}
            <PhotoSelectionToolbar
              open={selectionMode}
              selectedCount={selectedIds.size}
              alignRight={selectionToolbarAlignRight}
              closeLabel={t('common.cancel')}
              onClose={albumSelection.clearSelection}
              actions={[
                {
                  key: 'set-cover',
                  label: t('photos.albums.setCover'),
                  icon: <ImagePlus size={18} />,
                  onClick: () => void setCover(),
                  disabled: selectedIds.size !== 1 || saving,
                  tone: 'accent',
                },
                {
                  key: 'remove',
                  label: t('photos.albums.remove'),
                  icon: <Trash2 size={18} />,
                  onClick: () => void removeSelected(),
                  disabled: saving,
                  tone: 'danger',
                },
              ]}
            />
          </>
        )}
      </div>
    );
  }

  return (
    <div className={`albums-section ${styles.listView}`} ref={selectionContainerRef}>
      <div className={styles.listHeader}>
        <div>
          <h3 className={styles.listTitle}>{t('photos.albums.title')}</h3>
          <span className={styles.albumCount}>
            {t('photos.albums.albumCount', { count: albums.length })}
          </span>
        </div>
        <button type="button" className="ui-primary-action" onClick={() => setCreateOpen((current) => !current)}>
          <Plus size={16} /> {t('photos.albums.new')}
        </button>
      </div>

      {createOpen && (
        <section className={`glass ${styles.createForm}`}>
          <input
            autoFocus
            className="glass-input"
            maxLength={100}
            value={newTitle}
            placeholder={t('photos.albums.newTitle')}
            onChange={(event) => setNewTitle(event.target.value)}
          />
          <textarea
            className="glass-input"
            maxLength={1000}
            rows={2}
            value={newDescription}
            placeholder={t('photos.albums.description')}
            onChange={(event) => setNewDescription(event.target.value)}
          />
          <div className={styles.createActions}>
            <button type="button" className="ui-primary-action" disabled={saving || !newTitle.trim()} onClick={() => void createAlbum()}>
              {saving ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
              {t('photos.albums.create')}
            </button>
            <button type="button" className="ui-secondary-action" onClick={() => setCreateOpen(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </section>
      )}

      {error && <div className={styles.errorBanner}>{error}</div>}
      {loading && albums.length === 0 && <div className={styles.pageLoading}><Loader2 size={24} className="animate-spin" /></div>}

      <div className={`albums-grid ${styles.albumGrid}`}>
        {albums.map((album) => (
          <button
            type="button"
            key={album.id}
            onClick={() => openAlbum(album.id)}
            className={styles.albumTile}
          >
            <div className={styles.tileCover}>
              <AlbumCover album={album} />
            </div>
            <span className={`albums-tile-caption ${styles.tileCaption}`}>
                <strong className={styles.albumTitle}>{album.title}</strong>
              <span className={styles.tileItemCount}>
                {t('photos.albums.itemCount', { count: album.item_count })}
              </span>
            </span>
          </button>
        ))}
      </div>

      {!loading && albums.length === 0 && (
        <div className={styles.noAlbums}>
          <Images size={46} className={styles.noAlbumsIcon} />
          <div>{t('photos.albums.empty')}</div>
        </div>
      )}
    </div>
  );
};

export default AlbumsView;
