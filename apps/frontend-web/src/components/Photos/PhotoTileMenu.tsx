import React from 'react';
import { useTranslation } from 'react-i18next';
import { CheckSquare, Download, FolderOpen, FolderSearch, ImagePlus, Maximize2, RefreshCw, Square, Trash2 } from 'lucide-react';
import ContextMenu, { type ContextMenuItem } from '../common/ContextMenu';
import type { PhotoAsset } from './photoShared';

/** Where the menu was asked for, and of which photo. */
export interface PhotoTileMenuTarget {
  x: number;
  y: number;
  asset: PhotoAsset;
}

/** What the view around the tile lets the menu do; a missing one is not offered. */
export interface PhotoTileMenuActions {
  open: (asset: PhotoAsset) => void;
  /** Pick the photo, or put it back (the selection's own toggle); none where photos are not picked. */
  toggleSelected?: (asset: PhotoAsset) => void;
  isSelected?: (asset: PhotoAsset) => boolean;
  /** How many are picked: the album row then adds them all when this photo is one of them. */
  selectedCount?: number;
  addToAlbum?: (asset: PhotoAsset) => void;
  /** The file in the explorer, its folder open (not on a shared gallery). */
  showInExplorer?: (asset: PhotoAsset) => void;
  download?: (asset: PhotoAsset) => void;
  regeneratePreview?: (asset: PhotoAsset) => void;
  /** An album's own rows. */
  setAlbumCover?: (asset: PhotoAsset) => void;
  removeFromAlbum?: (asset: PhotoAsset) => void;
}

/**
 * A photo's right-click menu (photo-context-menu-2026-12-15.md): the app's `ContextMenu`, the explorer's, with what
 * can be done with the photo where it is drawn. Open first, then picking and albums, then the file itself.
 */
const PhotoTileMenu: React.FC<{ target: PhotoTileMenuTarget; actions: PhotoTileMenuActions; onClose: () => void }> = ({ target, actions, onClose }) => {
  const { t } = useTranslation();
  const { asset } = target;
  const selected = actions.isSelected?.(asset) ?? false;
  const items: ContextMenuItem[] = [
    { key: 'open', label: t('photos.menu.open'), icon: <Maximize2 size={16} />, onSelect: () => actions.open(asset) },
  ];
  if (actions.toggleSelected) {
    items.push({
      key: 'select',
      label: selected ? t('photos.menu.unselect') : t('photos.menu.select'),
      icon: selected ? <Square size={16} /> : <CheckSquare size={16} />,
      onSelect: () => actions.toggleSelected?.(asset),
    });
  }
  if (actions.addToAlbum) {
    const many = selected && (actions.selectedCount ?? 0) > 1;
    items.push({
      key: 'album',
      label: many ? t('photos.albums.addSelected', { count: actions.selectedCount }) : t('photos.albums.addToAlbum'),
      icon: <FolderOpen size={16} />,
      onSelect: () => actions.addToAlbum?.(asset),
    });
  }
  if (actions.setAlbumCover) {
    items.push({ key: 'cover', label: t('photos.albums.setCover'), icon: <ImagePlus size={16} />, onSelect: () => actions.setAlbumCover?.(asset) });
  }
  if (actions.removeFromAlbum) {
    items.push({ key: 'remove', label: t('photos.albums.remove'), icon: <Trash2 size={16} />, onSelect: () => actions.removeFromAlbum?.(asset), danger: true });
  }
  const fileRows: ContextMenuItem[] = [];
  if (actions.showInExplorer && asset.file_uuid) {
    fileRows.push({ key: 'explorer', label: t('photos.menu.showInExplorer'), icon: <FolderSearch size={16} />, onSelect: () => actions.showInExplorer?.(asset) });
  }
  if (actions.download && asset.content_url) {
    fileRows.push({ key: 'download', label: t('common.download'), icon: <Download size={16} />, onSelect: () => actions.download?.(asset) });
  }
  if (actions.regeneratePreview) {
    fileRows.push({ key: 'regenerate', label: t('photos.menu.regeneratePreview'), icon: <RefreshCw size={16} />, onSelect: () => actions.regeneratePreview?.(asset) });
  }
  if (fileRows.length > 0) fileRows[0] = { ...fileRows[0], separated: true };
  return (
    <ContextMenu
      x={target.x}
      y={target.y}
      label={t('photos.menu.label', { name: asset.filename })}
      items={[...items, ...fileRows]}
      onClose={onClose}
    />
  );
};

export default PhotoTileMenu;
