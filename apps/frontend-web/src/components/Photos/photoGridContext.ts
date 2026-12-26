import type React from 'react';
import { createContext, useContext } from 'react';
import type { PhotoAsset } from './photoShared';
import type { PhotoSelectionActivationEvent } from './usePhotoMultiSelect';

/**
 * What the photo tiles need from the view around them: which are
 * selected, what a click on one does, and whose preview is being made
 * again (`PhotoTiles` reads it and tells each tile its own part). The timeline, the search results, a person's photos and the similar
 * groups all draw the same tile; this saves passing the same six values
 * through each of them.
 */
export interface PhotoGridContextValue {
  selectionMode: boolean;
  selectedIds: ReadonlySet<number>;
  /**
   * A click or Enter on a tile: select it, or open it among `items`. A video
   * the search found opens at `startMs`, where it matched.
   */
  activate: (event: PhotoSelectionActivationEvent, asset: PhotoAsset, items: PhotoAsset[], startMs?: number | null) => void;
  /** A right-click on a tile: the photo's menu (photo-context-menu-2026-12-15.md). */
  openMenu?: (event: React.MouseEvent, asset: PhotoAsset, items: PhotoAsset[], startMs?: number | null) => void;
  /** Off when the server does not make previews: a `pending` asset then stays so for good. */
  derivativeGenerationEnabled: boolean;
  regeneratingIds: ReadonlySet<number>;
  /** Null where a preview cannot be made again (a shared gallery has no route for it, PA-255). */
  regenerate: ((asset: PhotoAsset, event?: React.MouseEvent) => void) | null;
}

export const PhotoGridContext = createContext<PhotoGridContextValue | null>(null);

export const usePhotoGrid = (): PhotoGridContextValue => {
  const value = useContext(PhotoGridContext);
  if (!value) throw new Error('A photo tile is drawn outside a PhotoGridContext');
  return value;
};
