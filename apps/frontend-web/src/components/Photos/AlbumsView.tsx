import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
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
import {
  SmartThumbnailImage,
  VideoDurationBadge,
  galleryThumbnailUrl,
  readError,
} from './photoShared';
import type { PhotoAsset } from './photoShared';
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
  <div style={{ width: '100%', height, minHeight: 0, background: '#050505', overflow: 'hidden', position: 'relative' }}>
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
      <span style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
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
      const { data } = await axios.get<PhotoAlbumListResponse>(`${apiBasePath}/albums`, {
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
      await axios.post(`${apiBasePath}/albums/${album.id}/items`, { asset_ids: assetIds });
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
      const { data: album } = await axios.post<PhotoAlbum>(`${apiBasePath}/albums`, { title });
      await axios.post(`${apiBasePath}/albums/${album.id}/items`, { asset_ids: assetIds });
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
        zIndex: 12000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '18px',
        background: 'rgba(0,0,0,0.72)',
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="glass" style={{ width: 'min(520px, 100%)', maxHeight: 'min(720px, 90vh)', display: 'flex', flexDirection: 'column', borderRadius: '12px', overflow: 'hidden' }}>
        <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', padding: '16px', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
          <div>
            <strong style={{ fontSize: '17px' }}>{t('photos.albums.addToAlbum', 'Add to album')}</strong>
            <div style={{ color: 'var(--text-muted)', fontSize: '12px', marginTop: '3px' }}>
              {t('photos.albums.selectedCount', { count: assetIds.length, defaultValue: '{{count}} selected' })}
            </div>
          </div>
          <button type="button" onClick={onClose} className="ui-secondary-action" aria-label={t('common.close', 'Close')}>
            <X size={17} />
          </button>
        </header>

        <div style={{ padding: '14px', display: 'flex', gap: '8px', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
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

        {error && <div style={{ margin: '12px 14px 0', color: '#fecaca', fontSize: '13px' }}>{error}</div>}
        <div style={{ overflowY: 'auto', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {loading && <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}><Loader2 size={20} className="animate-spin" /></div>}
          {!loading && albums.map((album) => (
            <button
              type="button"
              key={album.id}
              onClick={() => void addToAlbum(album)}
              disabled={busyId != null}
              style={{
                display: 'grid',
                gridTemplateColumns: '58px 1fr auto',
                gap: '12px',
                alignItems: 'center',
                padding: '8px',
                border: '1px solid rgba(255,255,255,0.08)',
                borderRadius: '8px',
                background: 'rgba(255,255,255,0.035)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <div style={{ width: 58, height: 58, borderRadius: '6px', overflow: 'hidden' }}>
                <AlbumCover album={album} />
              </div>
              <span style={{ minWidth: 0 }}>
              <strong style={{ display: 'block', overflowWrap: 'anywhere', wordBreak: 'break-word', lineHeight: 1.35 }}>{album.title}</strong>
                <span style={{ color: 'var(--text-muted)', fontSize: '12px' }}>
                  {t('photos.albums.itemCount', { count: album.item_count, defaultValue: '{{count}} items' })}
                </span>
              </span>
              {busyId === album.id ? <Loader2 size={18} className="animate-spin" /> : <Plus size={18} />}
            </button>
          ))}
          {!loading && albums.length === 0 && (
            <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>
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
      const { data } = await axios.get<PhotoAlbumListResponse>(`${apiBasePath}/albums`, {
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
      const { data } = await axios.get<PhotoAlbumDetailResponse>(`${apiBasePath}/albums/${albumId}`, {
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
      const { data } = await axios.post<PhotoAlbum>(`${apiBasePath}/albums`, {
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
      const { data } = await axios.patch<PhotoAlbum>(`${apiBasePath}/albums/${detail.album.id}`, {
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
      await axios.delete(`${apiBasePath}/albums/${detail.album.id}`);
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
      await axios.delete(`${apiBasePath}/albums/${detail.album.id}/items`, {
        data: { asset_ids: Array.from(selectedIds) },
      });
      setDetail((current) => current ? {
        ...current,
        album: {
          ...current.album,
          item_count: Math.max(0, current.album.item_count - selectedIds.size),
          cover_asset: current.album.cover_asset && selectedIds.has(current.album.cover_asset.id)
            ? null
            : current.album.cover_asset,
          cover_asset_id: current.album.cover_asset_id && selectedIds.has(current.album.cover_asset_id)
            ? null
            : current.album.cover_asset_id,
        },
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
      const { data } = await axios.put<PhotoAlbum>(`${apiBasePath}/albums/${detail.album.id}/cover`, {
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
      <div ref={selectionContainerRef} style={{ display: 'flex', flexDirection: 'column', gap: '14px', padding: isMobile ? '0 12px 16px' : undefined }}>
        {error && <div style={{ color: '#fecaca', padding: '10px 12px', background: 'rgba(239,68,68,0.12)', borderRadius: '8px' }}>{error}</div>}
        {loading && !detail && <div style={{ padding: '48px', textAlign: 'center' }}><Loader2 size={24} className="animate-spin" /></div>}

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
                gap: isMobile ? '8px' : '16px',
                padding: isMobile ? '12px 10px' : '14px',
                borderRadius: '10px',
                minWidth: 0,
              }}
            >
              <div style={{ width: '100%', alignSelf: 'center', aspectRatio: '1 / 1', overflow: 'hidden', borderRadius: '8px' }}>
                <AlbumCover album={detail.album} />
              </div>

              {editing ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '9px', minWidth: 0, minHeight: isMobile ? 76 : 150 }}>
                  <input className="glass-input" maxLength={100} value={titleDraft} onChange={(event) => setTitleDraft(event.target.value)} />
                  <textarea className="glass-input" maxLength={1000} rows={isMobile ? 2 : 3} value={descriptionDraft} onChange={(event) => setDescriptionDraft(event.target.value)} />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: 'auto', flexWrap: 'wrap' }}>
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
                  <h3 style={{ margin: 0, fontSize: isMobile ? '19px' : '24px', lineHeight: 1.25, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>{detail.album.title}</h3>
                  <div style={{ marginTop: '4px', color: 'var(--text-muted)', fontSize: '13px' }}>
                    {t('photos.albums.itemCount', { count: detail.album.item_count, defaultValue: '{{count}} items' })}
                  </div>
                  {detail.album.description && (
                    <p style={{ margin: '8px 0 0', color: 'var(--text-muted)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', wordBreak: 'break-word', lineHeight: 1.5 }}>
                      {detail.album.description}
                    </p>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: 'auto', paddingTop: '10px', flexWrap: 'wrap' }}>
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
                      border: selected ? '3px solid var(--accent-color, #60a5fa)' : 'none',
                      overflow: 'hidden',
                      cursor: 'pointer',
                      background: '#000',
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
                    {selectionMode && (
                      <span style={{ position: 'absolute', top: 7, right: 7, width: 24, height: 24, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: selected ? '#2563eb' : 'rgba(0,0,0,0.62)', border: '2px solid #fff', color: '#fff' }}>
                        {selected && <Check size={15} strokeWidth={3} />}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {assets.length === 0 && !loading && (
              <div style={{ padding: '50px 16px', textAlign: 'center', color: 'var(--text-muted)' }}>
                <Images size={42} style={{ marginBottom: '10px' }} />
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
    <div ref={selectionContainerRef} style={{ display: 'flex', flexDirection: 'column', gap: '14px', padding: isMobile ? '0 12px 16px' : undefined }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
        <div>
          <h3 style={{ margin: 0 }}>{t('photos.albums.title', 'Albums')}</h3>
          <span style={{ color: 'var(--text-muted)', fontSize: '12px' }}>
            {t('photos.albums.albumCount', { count: albums.length, defaultValue: '{{count}} albums' })}
          </span>
        </div>
        <button type="button" className="ui-primary-action" onClick={() => setCreateOpen((current) => !current)}>
          <Plus size={16} /> {t('photos.albums.new', 'New album')}
        </button>
      </div>

      {createOpen && (
        <section className="glass" style={{ padding: '14px', borderRadius: '9px', display: 'flex', flexDirection: 'column', gap: '9px' }}>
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
          <div style={{ display: 'flex', gap: '8px' }}>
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

      {error && <div style={{ color: '#fecaca', padding: '10px 12px', background: 'rgba(239,68,68,0.12)', borderRadius: '8px' }}>{error}</div>}
      {loading && albums.length === 0 && <div style={{ padding: '48px', textAlign: 'center' }}><Loader2 size={24} className="animate-spin" /></div>}

      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(auto-fill, minmax(190px, 1fr))', gap: isMobile ? '10px' : '14px' }}>
        {albums.map((album) => (
          <button
            type="button"
            key={album.id}
            onClick={() => openAlbum(album.id)}
            style={{
              padding: 0,
              overflow: 'hidden',
              borderRadius: '9px',
              border: '1px solid rgba(255,255,255,0.08)',
              background: 'rgba(255,255,255,0.035)',
              color: 'var(--text-primary)',
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <div style={{ width: '100%', aspectRatio: '4 / 3' }}>
              <AlbumCover album={album} />
            </div>
            <span style={{ display: 'block', padding: isMobile ? '10px' : '12px', minWidth: 0 }}>
                <strong style={{ display: 'block', overflowWrap: 'anywhere', wordBreak: 'break-word', lineHeight: 1.35 }}>{album.title}</strong>
              <span style={{ color: 'var(--text-muted)', fontSize: '12px', display: 'block', marginTop: '3px' }}>
                {t('photos.albums.itemCount', { count: album.item_count, defaultValue: '{{count}} items' })}
              </span>
            </span>
          </button>
        ))}
      </div>

      {!loading && albums.length === 0 && (
        <div style={{ padding: '54px 16px', textAlign: 'center', color: 'var(--text-muted)' }}>
          <Images size={46} style={{ marginBottom: '12px' }} />
          <div>{t('photos.albums.empty', 'No albums yet')}</div>
        </div>
      )}
    </div>
  );
};

export default AlbumsView;
