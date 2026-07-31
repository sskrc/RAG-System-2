import { useCallback, useLayoutEffect, useRef } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import {
  useTouchMultiSelect,
  type TouchSweepAction,
} from '../FileExplorer/utils/useTouchMultiSelect';

export interface PhotoSelectionActivationEvent {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

interface UsePhotoMultiSelectOptions {
  enabled: boolean;
  containerRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLElement | null>;
  selectionMode: boolean;
  selectedIds: Set<number>;
  setSelectionMode: Dispatch<SetStateAction<boolean>>;
  setSelectedIds: Dispatch<SetStateAction<Set<number>>>;
}

const sameSelection = (left: Set<number>, right: Set<number>) => {
  if (left.size !== right.size) return false;
  for (const id of left) {
    if (!right.has(id)) return false;
  }
  return true;
};

/**
 * FileExplorer と同じ写真選択操作を提供する。
 *
 * - PC: Ctrl/Cmd で個別選択、Shift で表示順の範囲選択
 * - Touch: 長押しで選択開始、選択中は指でなぞって連続範囲を選択
 */
export const usePhotoMultiSelect = ({
  enabled,
  containerRef,
  scrollRef,
  selectionMode,
  selectedIds,
  setSelectionMode,
  setSelectedIds,
}: UsePhotoMultiSelectOptions) => {
  const enabledRef = useRef(enabled);
  const selectionModeRef = useRef(selectionMode);
  const selectedIdsRef = useRef(selectedIds);
  const selectionAnchorIdRef = useRef<number | null>(null);
  const touchSweepAnchorIdRef = useRef<number | null>(null);
  const touchSweepBaseRef = useRef<Set<number>>(new Set());

  useLayoutEffect(() => {
    enabledRef.current = enabled;
    selectionModeRef.current = selectionMode;
    selectedIdsRef.current = selectedIds;
    if (!enabled || (!selectionMode && selectedIds.size === 0)) {
      selectionAnchorIdRef.current = null;
      touchSweepAnchorIdRef.current = null;
      touchSweepBaseRef.current = new Set();
    }
  }, [enabled, selectedIds, selectionMode]);

  const setMode = useCallback((next: boolean) => {
    selectionModeRef.current = next;
    setSelectionMode(next);
  }, [setSelectionMode]);

  const commitSelection = useCallback((next: Set<number>) => {
    const current = selectedIdsRef.current;
    selectedIdsRef.current = next;
    if (!sameSelection(current, next)) setSelectedIds(next);
    setMode(next.size > 0);
  }, [setMode, setSelectedIds]);

  const orderedAssetIds = useCallback(() => {
    const container = containerRef.current;
    if (!container) return [];

    const seen = new Set<number>();
    const ids: number[] = [];
    for (const tile of container.querySelectorAll<HTMLElement>('[data-file-id]')) {
      const id = Number(tile.dataset.fileId);
      if (!Number.isFinite(id) || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    return ids;
  }, [containerRef]);

  const rangeIds = useCallback((anchorId: number, targetId: number) => {
    const ordered = orderedAssetIds();
    const anchorIndex = ordered.indexOf(anchorId);
    const targetIndex = ordered.indexOf(targetId);
    if (anchorIndex === -1 || targetIndex === -1) return [targetId];
    const [from, to] = anchorIndex <= targetIndex
      ? [anchorIndex, targetIndex]
      : [targetIndex, anchorIndex];
    return ordered.slice(from, to + 1);
  }, [orderedAssetIds]);

  const clearSelection = useCallback(() => {
    selectionAnchorIdRef.current = null;
    touchSweepAnchorIdRef.current = null;
    touchSweepBaseRef.current = new Set();
    selectedIdsRef.current = new Set();
    setSelectedIds(new Set());
    setMode(false);
  }, [setMode, setSelectedIds]);

  const toggleSelection = useCallback((assetId: number) => {
    const next = new Set(selectedIdsRef.current);
    if (next.has(assetId)) next.delete(assetId);
    else next.add(assetId);
    selectionAnchorIdRef.current = assetId;
    commitSelection(next);
  }, [commitSelection]);

  const activateAsset = useCallback((
    event: PhotoSelectionActivationEvent,
    assetId: number,
    onOpen: () => void,
  ) => {
    if (!enabledRef.current) {
      onOpen();
      return;
    }

    if (event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      const ordered = orderedAssetIds();
      const anchorId = selectionAnchorIdRef.current
        ?? ordered.find((id) => selectedIdsRef.current.has(id))
        ?? assetId;
      selectionAnchorIdRef.current = anchorId;
      commitSelection(new Set(rangeIds(anchorId, assetId)));
      return;
    }

    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      event.stopPropagation();
      toggleSelection(assetId);
      return;
    }

    if (selectionModeRef.current) {
      event.preventDefault();
      event.stopPropagation();
      toggleSelection(assetId);
      return;
    }

    onOpen();
  }, [commitSelection, orderedAssetIds, rangeIds, toggleSelection]);

  const beginTouchSelection = useCallback((assetId: number): TouchSweepAction | null => {
    if (!enabledRef.current || !orderedAssetIds().includes(assetId)) return null;

    const current = selectedIdsRef.current;
    const wasSelected = current.has(assetId);
    const wasInMode = selectionModeRef.current;
    touchSweepBaseRef.current = new Set(current);
    touchSweepAnchorIdRef.current = assetId;
    if (selectionAnchorIdRef.current == null) selectionAnchorIdRef.current = assetId;

    const action: TouchSweepAction = wasSelected && wasInMode ? 'remove' : 'add';
    const next = new Set(current);
    if (action === 'remove') next.delete(assetId);
    else next.add(assetId);
    commitSelection(next);
    return action;
  }, [commitSelection, orderedAssetIds]);

  const applyTouchSweep = useCallback((assetId: number, action: TouchSweepAction) => {
    const anchorId = touchSweepAnchorIdRef.current ?? assetId;
    const affectedIds = rangeIds(anchorId, assetId);
    const next = new Set(touchSweepBaseRef.current);
    if (action === 'add') {
      for (const id of affectedIds) next.add(id);
    } else {
      for (const id of affectedIds) next.delete(id);
    }
    commitSelection(next);
  }, [commitSelection, rangeIds]);

  useTouchMultiSelect(containerRef, scrollRef, {
    isSelectionMode: () => enabledRef.current && selectionModeRef.current,
    onSweepBegin: beginTouchSelection,
    onSweepOver: applyTouchSweep,
    onDragStart: () => false,
    onDragMove: () => undefined,
    onDragEnd: () => undefined,
  });

  return {
    activateAsset,
    clearSelection,
  };
};

export default usePhotoMultiSelect;
