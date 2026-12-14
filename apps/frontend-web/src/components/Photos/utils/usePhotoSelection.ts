import type React from 'react';
import { useState } from 'react';
import { usePhotoMultiSelect } from '../usePhotoMultiSelect';

interface UsePhotoSelectionOptions {
  /** The view shows photos that can be picked (not the people grid, not a shared gallery). */
  enabled: boolean;
  scrollRef: React.RefObject<HTMLElement | null>;
  /** Where the selection was made: it is dropped when this changes (another tab, another person). */
  scopeKey: string;
}

/**
 * Picking photos in a grid to add them to an album: Ctrl/Shift on a
 * computer, a long press and a sweep on a touch screen
 * (`usePhotoMultiSelect`), and whether the album picker is open.
 */
export const usePhotoSelection = ({ enabled, scrollRef, scopeKey }: UsePhotoSelectionOptions) => {
  const [mode, setMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [scope, setScope] = useState(scopeKey);
  if (scope !== scopeKey) {
    setScope(scopeKey);
    setMode(false);
    setSelectedIds(new Set());
    setPickerOpen(false);
  }

  const { activateAsset, clearSelection } = usePhotoMultiSelect({
    enabled,
    containerRef: scrollRef,
    scrollRef,
    selectionMode: mode,
    selectedIds,
    setSelectionMode: setMode,
    setSelectedIds,
  });

  /** Pick one photo, or put it back, as a Ctrl+click does (the right-click menu's row). */
  const toggle = (assetId: number) => activateAsset(
    { shiftKey: false, ctrlKey: true, metaKey: false, preventDefault: () => undefined, stopPropagation: () => undefined },
    assetId,
    () => undefined,
  );

  return {
    enabled,
    mode,
    selectedIds,
    activateAsset,
    toggle,
    clearSelection,
    pickerOpen,
    setPickerOpen,
  };
};

export type PhotoSelection = ReturnType<typeof usePhotoSelection>;
