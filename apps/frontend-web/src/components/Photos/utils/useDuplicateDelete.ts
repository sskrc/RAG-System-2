import { useCallback, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiClient, apiUrl, routes } from '../../../lib/api';
import { readError } from '../photoShared';
import type { SimilarityGroup } from '../photoTypes';

/**
 * The "delete the duplicates, keep these" flow behind `DuplicateDeleteModal`.
 *
 * Split out of `PhotoExplorer` (frontend-structure-leftovers-2026-10-13.md): it was the one cluster in
 * that component with a single entry point and no back-and-forth with the
 * others — everything it touches outside itself happens in one function, and
 * that is passed in rather than reached for.
 */
export interface UseDuplicateDeleteOptions {
  /** Drop the deleted assets from the similarity groups already on screen. */
  onGroupsChange: (update: (groups: SimilarityGroup[]) => SimilarityGroup[]) => void;
  /** Reload whatever the deletion invalidated (assets, similarity, people). */
  onDeleted: () => Promise<void>;
  onError: (message: string) => void;
  t: TFunction;
}

/**
 * Assets in `group` that are not being kept — i.e. what "delete" deletes.
 *
 * Empty when there is nothing to delete *or* when nothing is kept: deleting a
 * whole similarity group is never what the button means, and the modal lets
 * the user untick every row.
 */
export function duplicateDeletionTargets(
  group: SimilarityGroup | null,
  keepIds: number[],
): SimilarityGroup['items'][number]['asset'][] {
  if (!group) return [];
  const keep = new Set(keepIds);
  if (keep.size === 0) return [];
  return group.items.map((item) => item.asset).filter((asset) => !keep.has(asset.id));
}

/**
 * Drop deleted assets from the similarity groups on screen, and drop any group
 * left with fewer than two items — a "duplicate" group of one is not one.
 *
 * Matches on both the asset id and the inode: the same file can be reported
 * under either while the index catches up.
 */
export function pruneDeletedFromGroups(
  groups: SimilarityGroup[],
  deleted: { id: number; ino: number }[],
): SimilarityGroup[] {
  const deletedIds = new Set(deleted.map((asset) => asset.id));
  const deletedInos = new Set(deleted.map((asset) => asset.ino));
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter(
        (item) => !deletedIds.has(item.asset.id) && !deletedInos.has(item.asset.ino),
      ),
    }))
    .filter((group) => group.items.length >= 2);
}

/** Requests sent at the same time: a burst of a hundred photos must not hold the server's writer. */
const DELETES_AT_ONCE = 4;

/** Runs `work` on every item, `limit` at a time, and says which went through: one refusal stops nothing. */
export async function settleInTurn<T>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<unknown>,
): Promise<{ done: T[]; failed: { item: T; error: unknown }[] }> {
  const done: T[] = [];
  const failed: { item: T; error: unknown }[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      try {
        await work(item);
        done.push(item);
      } catch (error) {
        failed.push({ item, error });
      }
    }
  }));
  return { done, failed };
}

export interface UseDuplicateDelete {
  /** The group being resolved, or `null` when the modal is closed. */
  group: SimilarityGroup | null;
  /** Assets the user wants to keep; everything else in the group is deleted. */
  keepIds: number[];
  deleting: boolean;
  open: (group: SimilarityGroup) => void;
  close: () => void;
  toggleKeep: (assetId: number) => void;
  confirm: () => Promise<void>;
}

export function useDuplicateDelete({
  onGroupsChange,
  onDeleted,
  onError,
  t,
}: UseDuplicateDeleteOptions): UseDuplicateDelete {
  const [group, setGroup] = useState<SimilarityGroup | null>(null);
  const [keepIds, setKeepIds] = useState<number[]>([]);
  const [deleting, setDeleting] = useState(false);

  const open = useCallback((next: SimilarityGroup) => {
    setGroup(next);
    // Everything starts kept, so a mis-click cannot delete anything.
    setKeepIds(next.items.map((item) => item.asset.id));
    setDeleting(false);
  }, []);

  const close = useCallback(() => {
    // Closing mid-delete would leave the modal's progress invisible while the
    // requests are still in flight.
    setDeleting((busy) => {
      if (!busy) {
        setGroup(null);
        setKeepIds([]);
      }
      return busy;
    });
  }, []);

  const toggleKeep = useCallback((assetId: number) => {
    setKeepIds((prev) => (
      prev.includes(assetId)
        ? prev.filter((id) => id !== assetId)
        : [...prev, assetId]
    ));
  }, []);

  const confirm = useCallback(async () => {
    if (!group || deleting) return;
    const targets = duplicateDeletionTargets(group, keepIds);
    if (targets.length === 0) return;
    setDeleting(true);
    try {
      const { done, failed } = await settleInTurn(targets, DELETES_AT_ONCE, (asset) => (
        apiClient.delete(apiUrl(routes.inode, { ino: asset.ino }))
      ));
      if (failed.length > 0) {
        const reason = readError(failed[0].error, t('photos.errors.deleteDuplicates'));
        onError(t('photos.errors.deleteDuplicatesSome', { failed: failed.length, total: targets.length, reason }));
      }
      if (done.length === 0) return;
      const prune = (groups: SimilarityGroup[]) => pruneDeletedFromGroups(groups, done);
      // Twice on purpose: once now so the gallery updates immediately, and
      // again after the reloads, because the backend can still be returning
      // the deleted assets while its index catches up.
      onGroupsChange(prune);
      if (failed.length === 0) {
        setGroup(null);
        setKeepIds([]);
      } else {
        // The dialog stays with what is left: the kept ones as they were, and
        // the refused ones to try again.
        const gone = new Set(done.map((asset) => asset.id));
        setGroup({ ...group, items: group.items.filter((item) => !gone.has(item.asset.id)) });
      }
      await onDeleted();
      onGroupsChange(prune);
    } catch (e: unknown) {
      onError(readError(e, t('photos.errors.deleteDuplicates')));
    } finally {
      setDeleting(false);
    }
  }, [group, keepIds, deleting, onGroupsChange, onDeleted, onError, t]);

  return { group, keepIds, deleting, open, close, toggleKeep, confirm };
}
