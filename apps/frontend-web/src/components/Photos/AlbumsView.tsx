import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../../lib/api';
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
import { galleryThumbnailUrl, readError } from './photoShared';
import type { PhotoAsset } from './photoShared';
import { SmartThumbnailImage, VideoDurationBadge } from './PhotoThumbnails';
import { getAlbumIdFromUrl, setAlbumIdInUrl } from './albumShared';
import { usePhotoMultiSelect } from './usePhotoMultiSelect';
import PhotoSelectionToolbar from './PhotoSelectionToolbar';
import AlbumShareModal from './AlbumShareModal';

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
  apiBasePath: string;
  isMobile: boolean;
  gridColumns: string;
  gridGap: string;
  onOpenAsset: (asset: PhotoAsset, items: PhotoAsset[]) => void;
  selectionScrollRef?: React.RefObject<HTMLElement | null>;
  selectionToolbarAlignRight: boolean;
}

interface AlbumPickerModalProps {
  open: boolean;
  apiBasePath: string;
  assetIds: number[];
  onClose: () => void;
  onAdded: (album: PhotoAlbum) => void;
}

const normalizeAlbums = (value: unknown): PhotoAlbum[] => (
  Array.isArray(value) ? value as PhotoAlbum[] : []
);

const AlbumCover: React.FC<{
  album: PhotoAlbum;
  height?: string | number;
}> = ({ album, height = '100%' }) => (
  // The cover slot is the floor a photo sits on, so it keeps the fixed
  // `--media-ground` rather than a chrome surface that inverts.
  <div style={{ width: '100%', height, minHeight: 0, background: 'var(--media-ground)', overflow: 'hidden', position: 'relative' }}>
    {album.cover_asset ? (
      <>
        <SmartThumbnailImage
          src={galleryThumbnailUrl(album.cover_asset)}
          alt=""
          fallback={<ImageIcon size={30} color="var(--text-muted)" />}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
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
  apiBasePath,
  assetIds,
  onClose,
  onAdded,
}) => {
  const { t } = useTranslation();
  const [albums, setAlbums] = useState<PhotoAlbum[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | 'new' | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [error, setError] = useState<string | null>(null);

  const loadAlbums = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await apiClient.get<PhotoAlbumListResponse>(`${apiBasePath}/albums`, {
        params: { limit: 200 },
      });
      setAlbums(normalizeAlbums(data?.albums));
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.load', 'Failed to load albums')));
    } finally {
      setLoading(false);
    }
  }, [apiBasePath, t]);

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
      await apiClient.post(`${apiBasePath}/albums/${album.id}/items`, { asset_ids: assetIds });
      onAdded({ ...album, item_count: album.item_count + assetIds.length });
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.add', 'Failed to add photos to album')));
    } finally {
      setBusyId(null);
    }
  };

  const createAndAdd = async () => {
    const title = newTitle.trim();
    if (!title) return;
    setBusyId('new');
    setError(null);
    try {
      const { data: album } = await apiClient.post<PhotoAlbum>(`${apiBasePath}/albums`, { title });
      await apiClient.post(`${apiBasePath}/albums/${album.id}/items`, { asset_ids: assetIds });
      onAdded({ ...album, item_count: assetIds.length });
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.create', 'Failed to create album')));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('photos.albums.addToAlbum', 'Add to album')}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 'var(--z-over-viewer)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 'var(--space-6)',
        background: 'var(--overlay-scrim)',
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="glass" style={{ width: 'min(520px, 100%)', maxHeight: 'min(720px, 90vh)', display: 'flex', flexDirection: 'column', borderRadius: 'var(--radius-3)', overflow: 'hidden' }}>
        <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-5)', padding: 'var(--space-6)', borderBottom: '1px solid var(--border-color)' }}>
          <div>
            <strong style={{ fontSize: 'var(--text-4)' }}>{t('photos.albums.addToAlbum', 'Add to album')}</strong>
            <div style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)', marginTop: 'var(--space-1)' }}>
              {t('photos.albums.selectedCount', { count: assetIds.length, defaultValue: '{{count}} selected' })}
            </div>
          </div>
          <button type="button" onClick={onClose} className="ui-secondary-action" aria-label={t('common.close', 'Close')}>
            <X size={17} />
          </button>
        </header>

        <div style={{ padding: 'var(--space-5)', display: 'flex', gap: 'var(--space-4)', borderBottom: '1px solid var(--border-color)' }}>
          <input
            className="glass-input"
            value={newTitle}
            maxLength={100}
            placeholder={t('photos.albums.newTitle', 'New album name')}
            onChange={(event) => setNewTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void createAndAdd();
            }}
            style={{ flex: 1, minWidth: 0 }}
          />
          <button
            type="button"
            className="ui-primary-action"
            disabled={!newTitle.trim() || busyId != null}
            onClick={() => void createAndAdd()}
          >
            {busyId === 'new' ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
            {t('photos.albums.create', 'Create')}
          </button>
        </div>

        {error && <div style={{ margin: 'var(--space-5) var(--space-5) 0', color: 'var(--danger)', fontSize: 'var(--text-3)' }}>{error}</div>}
        <div style={{ overflowY: 'auto', padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          {loading && <div style={{ padding: 'var(--space-8)', textAlign: 'center', color: 'var(--text-muted)' }}><Loader2 size={20} className="animate-spin" /></div>}
          {!loading && albums.map((album) => (
            <button
              type="button"
              key={album.id}
              onClick={() => void addToAlbum(album)}
              disabled={busyId != null}
              style={{
                display: 'grid',
                gridTemplateColumns: '58px 1fr auto',
                gap: 'var(--space-5)',
                alignItems: 'center',
                padding: 'var(--space-4)',
                border: '1px solid var(--border-color)',
                borderRadius: 'var(--radius-2)',
                background: 'var(--surface-color)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <div style={{ width: 58, height: 58, borderRadius: 'var(--radius-1)', overflow: 'hidden' }}>
                <AlbumCover album={album} />
              </div>
              <span style={{ minWidth: 0 }}>
              <strong style={{ display: 'block', overflowWrap: 'anywhere', wordBreak: 'break-word', lineHeight: 'var(--leading-tight)' }}>{album.title}</strong>
                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
                  {t('photos.albums.itemCount', { count: album.item_count, defaultValue: '{{count}} items' })}
                </span>
              </span>
              {busyId === album.id ? <Loader2 size={18} className="animate-spin" /> : <Plus size={18} />}
            </button>
          ))}
          {!loading && albums.length === 0 && (
            <div style={{ padding: 'var(--space-8)', textAlign: 'center', color: 'var(--text-muted)' }}>
              {t('photos.albums.empty', 'No albums yet')}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

const AlbumsView: React.FC<AlbumsViewProps> = ({
  apiBasePath,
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
  const [detail, setDetail] = useState<PhotoAlbumDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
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

  const loadAlbums = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await apiClient.get<PhotoAlbumListResponse>(`${apiBasePath}/albums`, {
        params: { limit: 200 },
      });
      setAlbums(normalizeAlbums(data?.albums));
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.load', 'Failed to load albums')));
    } finally {
      setLoading(false);
    }
  }, [apiBasePath, t]);

  const loadAlbum = useCallback(async (albumId: number, append = false) => {
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError(null);
    try {
      const offset = append ? (detail?.next_offset ?? detail?.assets?.length ?? 0) : 0;
      const { data } = await apiClient.get<PhotoAlbumDetailResponse>(`${apiBasePath}/albums/${albumId}`, {
        params: { limit: 200, offset },
      });
      setDetail((current) => append && current
        ? { ...data, assets: [...(current.assets ?? []), ...(data.assets ?? [])] }
        : { ...data, assets: Array.isArray(data.assets) ? data.assets : [] });
      if (!append) {
        setTitleDraft(data.album.title);
        setDescriptionDraft(data.album.description ?? '');
      }
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.loadDetail', 'Failed to load album')));
      if (!append) {
        setActiveAlbumId(null);
        setAlbumIdInUrl(null);
      }
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [apiBasePath, detail?.assets?.length, detail?.next_offset, t]);

  useEffect(() => {
    void loadAlbums();
  }, [loadAlbums]);

  useEffect(() => {
    if (activeAlbumId != null) void loadAlbum(activeAlbumId);
    else setDetail(null);
  // `loadAlbum` changes after pagination; opening is keyed only by the active id.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAlbumId]);

  useEffect(() => {
    const onPopState = () => setActiveAlbumId(getAlbumIdFromUrl());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const openAlbum = (albumId: number) => {
    albumSelection.clearSelection();
    setActiveAlbumId(albumId);
    setAlbumIdInUrl(albumId, true);
  };

  const closeAlbum = () => {
    setActiveAlbumId(null);
    setDetail(null);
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
      const { data } = await apiClient.post<PhotoAlbum>(`${apiBasePath}/albums`, {
        title,
        description: newDescription.trim(),
      });
      setAlbums((current) => [data, ...current]);
      setNewTitle('');
      setNewDescription('');
      setCreateOpen(false);
      openAlbum(data.id);
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.create', 'Failed to create album')));
    } finally {
      setSaving(false);
    }
  };

  const saveAlbum = async () => {
    if (!detail || !titleDraft.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const { data } = await apiClient.patch<PhotoAlbum>(`${apiBasePath}/albums/${detail.album.id}`, {
        title: titleDraft.trim(),
        description: descriptionDraft.trim(),
      });
      setDetail((current) => current ? { ...current, album: data } : current);
      setEditing(false);
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.update', 'Failed to update album')));
    } finally {
      setSaving(false);
    }
  };

  const deleteAlbum = async () => {
    if (!detail) return;
    if (!window.confirm(t('photos.albums.confirmDelete', 'Delete this album? Photos will not be deleted.'))) return;
    setSaving(true);
    try {
      await apiClient.delete(`${apiBasePath}/albums/${detail.album.id}`);
      closeAlbum();
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.delete', 'Failed to delete album')));
    } finally {
      setSaving(false);
    }
  };

  const removeSelected = async () => {
    if (!detail || selectedIds.size === 0) return;
    setSaving(true);
    setError(null);
    try {
      const { data } = await apiClient.delete<{ album: PhotoAlbum; changed_count: number }>(
        `${apiBasePath}/albums/${detail.album.id}/items`,
        { data: { asset_ids: Array.from(selectedIds) } },
      );
      setDetail((current) => current ? {
        ...current,
        album: data.album,
        assets: (current.assets ?? []).filter((asset) => !selectedIds.has(asset.id)),
      } : current);
      albumSelection.clearSelection();
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.remove', 'Failed to remove photos from album')));
    } finally {
      setSaving(false);
    }
  };

  const setCover = async () => {
    if (!detail || selectedIds.size !== 1) return;
    const assetId = Array.from(selectedIds)[0];
    setSaving(true);
    setError(null);
    try {
      const { data } = await apiClient.put<PhotoAlbum>(`${apiBasePath}/albums/${detail.album.id}/cover`, {
        asset_id: assetId,
      });
      setDetail((current) => current ? { ...current, album: data } : current);
      albumSelection.clearSelection();
    } catch (requestError: unknown) {
      setError(readError(requestError, t('photos.albums.errors.cover', 'Failed to set album cover')));
    } finally {
      setSaving(false);
    }
  };

  const assets = useMemo(() => detail?.assets ?? [], [detail?.assets]);

  if (activeAlbumId != null) {
    return (
      <div ref={selectionContainerRef} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)', padding: isMobile ? '0 var(--space-5) var(--space-6)' : undefined }}>
        {error && <div style={{ color: 'var(--danger)', padding: 'var(--space-4) var(--space-5)', background: 'var(--danger-soft)', borderRadius: 'var(--radius-2)' }}>{error}</div>}
        {loading && !detail && <div style={{ padding: 'var(--space-11)', textAlign: 'center' }}><Loader2 size={24} className="animate-spin" /></div>}

        {detail && (
          <>
            <section
              className="glass"
              style={{
                display: 'grid',
                gridTemplateColumns: isMobile
                  ? '76px minmax(0, 1fr)'
                  : '150px minmax(0, 1fr)',
                alignItems: 'stretch',
                gap: isMobile ? 'var(--space-4)' : 'var(--space-6)',
                padding: isMobile ? 'var(--space-5) var(--space-4)' : 'var(--space-5)',
                borderRadius: 'var(--radius-2)',
                minWidth: 0,
              }}
            >
              <div style={{ width: '100%', alignSelf: 'center', aspectRatio: '1 / 1', overflow: 'hidden', borderRadius: 'var(--radius-2)' }}>
                <AlbumCover album={detail.album} />
              </div>

              {editing ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', minWidth: 0, minHeight: isMobile ? 76 : 150 }}>
                  <input className="glass-input" maxLength={100} value={titleDraft} onChange={(event) => setTitleDraft(event.target.value)} />
                  <textarea className="glass-input" maxLength={1000} rows={isMobile ? 2 : 3} value={descriptionDraft} onChange={(event) => setDescriptionDraft(event.target.value)} />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-4)', marginTop: 'auto', flexWrap: 'wrap' }}>
                    <button type="button" className="ui-primary-action" onClick={() => void saveAlbum()} disabled={saving || !titleDraft.trim()}>
                      {saving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
                      {t('common.save', 'Save')}
                    </button>
                    <button type="button" className="ui-secondary-action" onClick={() => setEditing(false)}>
                      <X size={16} /> {t('common.cancel', 'Cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ minWidth: 0, minHeight: isMobile ? 76 : 150, display: 'flex', flexDirection: 'column' }}>
                  <h3 style={{ margin: 0, fontSize: 'var(--text-page-title)', lineHeight: 'var(--leading-tight)', overflowWrap: 'anywhere', wordBreak: 'break-word' }}>{detail.album.title}</h3>
                  <div style={{ marginTop: 'var(--space-2)', color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>
                    {t('photos.albums.itemCount', { count: detail.album.item_count, defaultValue: '{{count}} items' })}
                  </div>
                  {detail.album.description && (
                    <p style={{ margin: 'var(--space-4) 0 0', color: 'var(--text-muted)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', wordBreak: 'break-word', lineHeight: 'var(--leading-normal)' }}>
                      {detail.album.description}
                    </p>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-4)', marginTop: 'auto', paddingTop: 'var(--space-4)', flexWrap: 'wrap' }}>
                    <button type="button" className="ui-secondary-action" onClick={() => setShareOpen(true)}>
                      <Share2 size={16} /> {t('photos.albums.share', 'Share')}
                    </button>
                    <button type="button" className="ui-secondary-action" onClick={() => setEditing(true)}>
                      <Edit3 size={16} /> {t('common.edit', 'Edit')}
                    </button>
                    <button type="button" className="ui-secondary-action" onClick={() => void deleteAlbum()} disabled={saving}>
                      <Trash2 size={16} /> {t('common.delete', 'Delete')}
                    </button>
                  </div>
                </div>
              )}
            </section>

            <AlbumShareModal
              open={shareOpen}
              album={detail.album}
              apiBasePath={apiBasePath}
              onClose={() => setShareOpen(false)}
            />

            <div style={{ display: 'grid', gridTemplateColumns: gridColumns, gap: gridGap }}>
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
                    aria-pressed={selectionMode ? selected : undefined}
                    title={asset.filename}
                    style={{
                      position: 'relative',
                      padding: 0,
                      border: selected ? '3px solid var(--accent-primary)' : 'none',
                      overflow: 'hidden',
                      cursor: 'pointer',
                      background: 'var(--media-ground)',
                      aspectRatio: '1 / 1',
                    }}
                  >
                    <SmartThumbnailImage
                      src={galleryThumbnailUrl(asset)}
                      alt=""
                      fallback={<ImageIcon size={24} color="var(--text-muted)" />}
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                    />
                    <VideoDurationBadge mediaType={asset.media_type} durationMs={asset.duration_ms} />
                    {/* Drawn on the thumbnail: plate, ring and glyph all come from
                        the on-media family, which is identical in every theme.
                        The selected fill is a solid, so it stays as it is. */}
                    {selectionMode && (
                      <span style={{ position: 'absolute', top: 7, right: 7, width: 24, height: 24, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: selected ? 'var(--info-solid)' : 'var(--on-media-plate)', border: '2px solid var(--on-media-border)', color: 'var(--on-media-text)' }}>
                        {selected && <Check size={15} strokeWidth={3} />}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {assets.length === 0 && !loading && (
              <div style={{ padding: 'var(--space-11) var(--space-6)', textAlign: 'center', color: 'var(--text-muted)' }}>
                <Images size={42} style={{ marginBottom: 'var(--space-4)' }} />
                <div>{t('photos.albums.noPhotos', 'This album has no photos')}</div>
              </div>
            )}
            {detail.has_more && (
              <button type="button" className="ui-secondary-action" disabled={loadingMore} onClick={() => void loadAlbum(detail.album.id, true)} style={{ alignSelf: 'center' }}>
                {loadingMore && <Loader2 size={16} className="animate-spin" />}
                {t('photos.albums.loadMore', 'Load more')}
              </button>
            )}
            <PhotoSelectionToolbar
              open={selectionMode}
              selectedCount={selectedIds.size}
              alignRight={selectionToolbarAlignRight}
              closeLabel={t('common.cancel', 'Cancel')}
              onClose={albumSelection.clearSelection}
              actions={[
                {
                  key: 'set-cover',
                  label: t('photos.albums.setCover', 'Set cover'),
                  icon: <ImagePlus size={18} />,
                  onClick: () => void setCover(),
                  disabled: selectedIds.size !== 1 || saving,
                  tone: 'accent',
                },
                {
                  key: 'remove',
                  label: t('photos.albums.remove', 'Remove from album'),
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
    <div ref={selectionContainerRef} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)', padding: isMobile ? '0 var(--space-5) var(--space-6)' : undefined }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-5)' }}>
        <div>
          <h3 style={{ margin: 0 }}>{t('photos.albums.title', 'Albums')}</h3>
          <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
            {t('photos.albums.albumCount', { count: albums.length, defaultValue: '{{count}} albums' })}
          </span>
        </div>
        <button type="button" className="ui-primary-action" onClick={() => setCreateOpen((current) => !current)}>
          <Plus size={16} /> {t('photos.albums.new', 'New album')}
        </button>
      </div>

      {createOpen && (
        <section className="glass" style={{ padding: 'var(--space-5)', borderRadius: 'var(--radius-2)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <input
            autoFocus
            className="glass-input"
            maxLength={100}
            value={newTitle}
            placeholder={t('photos.albums.newTitle', 'New album name')}
            onChange={(event) => setNewTitle(event.target.value)}
          />
          <textarea
            className="glass-input"
            maxLength={1000}
            rows={2}
            value={newDescription}
            placeholder={t('photos.albums.description', 'Description (optional)')}
            onChange={(event) => setNewDescription(event.target.value)}
          />
          <div style={{ display: 'flex', gap: 'var(--space-4)' }}>
            <button type="button" className="ui-primary-action" disabled={saving || !newTitle.trim()} onClick={() => void createAlbum()}>
              {saving ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
              {t('photos.albums.create', 'Create')}
            </button>
            <button type="button" className="ui-secondary-action" onClick={() => setCreateOpen(false)}>
              {t('common.cancel', 'Cancel')}
            </button>
          </div>
        </section>
      )}

      {error && <div style={{ color: 'var(--danger)', padding: 'var(--space-4) var(--space-5)', background: 'var(--danger-soft)', borderRadius: 'var(--radius-2)' }}>{error}</div>}
      {loading && albums.length === 0 && <div style={{ padding: 'var(--space-11)', textAlign: 'center' }}><Loader2 size={24} className="animate-spin" /></div>}

      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(auto-fill, minmax(190px, 1fr))', gap: isMobile ? 'var(--space-4)' : 'var(--space-5)' }}>
        {albums.map((album) => (
          <button
            type="button"
            key={album.id}
            onClick={() => openAlbum(album.id)}
            style={{
              padding: 0,
              overflow: 'hidden',
              borderRadius: 'var(--radius-2)',
              border: '1px solid var(--border-color)',
              background: 'var(--surface-color)',
              color: 'var(--text-primary)',
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <div style={{ width: '100%', aspectRatio: '4 / 3' }}>
              <AlbumCover album={album} />
            </div>
            <span style={{ display: 'block', padding: isMobile ? 'var(--space-4)' : 'var(--space-5)', minWidth: 0 }}>
                <strong style={{ display: 'block', overflowWrap: 'anywhere', wordBreak: 'break-word', lineHeight: 'var(--leading-tight)' }}>{album.title}</strong>
              <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)', display: 'block', marginTop: 'var(--space-1)' }}>
                {t('photos.albums.itemCount', { count: album.item_count, defaultValue: '{{count}} items' })}
              </span>
            </span>
          </button>
        ))}
      </div>

      {!loading && albums.length === 0 && (
        <div style={{ padding: 'var(--space-11) var(--space-6)', textAlign: 'center', color: 'var(--text-muted)' }}>
          <Images size={46} style={{ marginBottom: 'var(--space-5)' }} />
          <div>{t('photos.albums.empty', 'No albums yet')}</div>
        </div>
      )}
    </div>
  );
};

export default AlbumsView;
