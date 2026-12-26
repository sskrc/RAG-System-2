import React from 'react';
import { useEventCallback } from '../../hooks/useEventCallback';
import PhotoAssetTile, { type PhotoTileHandler, type PhotoTileMenuHandler } from './PhotoAssetTile';
import { usePhotoGrid } from './photoGridContext';
import type { PhotoAsset } from './photoShared';

interface PhotoTilesProps {
  /** The photos drawn here: a day's, a group's or the whole list. */
  assets: PhotoAsset[];
  /** The list they are in: the preview steps through it. */
  items: PhotoAsset[];
  /** Show where in a video the search matched (`PhotoAssetTile`). */
  showMatch?: boolean;
}

/**
 * The tiles of a grid. This reads what the view around says of all of them (`PhotoGridContext`) and tells each tile
 * its own part: a tile that read the context, or was handed the list, was drawn again with every page loaded and
 * every photo picked, all 5,000 of them (project-review-fixes-2026-12-26.md). The list is read when a photo is opened.
 */
const PhotoTiles: React.FC<PhotoTilesProps> = ({ assets, items, showMatch = false }) => {
  const grid = usePhotoGrid();
  const activate = useEventCallback((...[event, asset, startMs]: Parameters<PhotoTileHandler>) => grid.activate(event, asset, items, startMs));
  const openMenu = useEventCallback((...[event, asset, startMs]: Parameters<PhotoTileMenuHandler>) => grid.openMenu?.(event, asset, items, startMs));
  return assets.map((asset) => (
    <PhotoAssetTile
      key={asset.id}
      asset={asset}
      showMatch={showMatch}
      selectionMode={grid.selectionMode}
      selected={grid.selectedIds.has(asset.id)}
      regenerating={grid.regeneratingIds.has(asset.id)}
      derivativeGenerationEnabled={grid.derivativeGenerationEnabled}
      regenerate={grid.regenerate}
      onActivate={activate}
      onOpenMenu={grid.openMenu ? openMenu : undefined}
    />
  ));
};

export default PhotoTiles;
