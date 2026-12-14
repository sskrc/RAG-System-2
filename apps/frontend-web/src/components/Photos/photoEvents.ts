import { createContext, useContext, useEffect, useEffectEvent } from 'react';
import type { PhotoAsset } from './photoShared';
import type { PhotoAssetDetail } from './photoTypes';
import type { PhotoSubject, PhotoTab } from './photoRoute';

/** What `GET {apiBase}/events` sends. */
export type PhotoEvent =
  | {
      type: 'asset_changed';
      asset_id: number;
      ino: number;
      file_uuid: string;
      virtual_path: string;
      media_type: string;
      status: string;
      reason: string;
    }
  | {
      type: 'asset_deleted';
      asset_id: number;
      ino: number;
      file_uuid: string;
      virtual_path: string;
      media_type: string;
    }
  | {
      type: 'people_changed';
      asset_id?: number | null;
      person_ids: number[];
      cluster_ids: number[];
      reason: string;
    }
  | {
      type: 'similarity_changed';
      asset_id?: number | null;
      group_id?: number | null;
      status?: string | null;
      reason: string;
    }
  | {
      type: 'scan_completed';
      scanned: number;
      indexed: number;
      queued: number;
      skipped: number;
    }
  | {
      // A directory rename/move rewrote the virtual_path of every asset below it.
      type: 'assets_moved';
      old_path: string;
      new_path: string;
      count: number;
    }
  | {
      // The derivative cache was dropped as a whole (a preview setting
      // changed); every asset is `generating` again until the preview worker
      // rebuilds it and sends `asset_changed` with reason `preview_ready`.
      type: 'derivatives_invalidated';
      count: number;
      reason: string;
    }
  | {
      // What was said while the view was not listening is not known: the stream fell behind, came
      // back after a drop, or was opened for another tab (live-sync-photos-2026-12-15.md P2). Also
      // put in by the view itself when the user's own photo settings changed elsewhere.
      type: 'resync';
    };

/**
 * What the view shows, for the server to leave out events about the rest:
 * the tab (a person's page counts as people), and the one person or face
 * cluster in focus — the open subject, or the search's single person filter.
 */
export const photoEventScope = (
  tab: PhotoTab,
  subject: PhotoSubject | null,
  selectedPersonIds: readonly number[],
  selectedClusterId: number | '',
): string => {
  const params = new URLSearchParams();
  params.set('tab', subject ? 'people' : tab);
  const personScope = subject?.kind === 'person'
    ? subject.id
    : !subject && tab === 'search' && selectedPersonIds.length === 1 ? selectedPersonIds[0] : null;
  const clusterScope = subject?.kind === 'cluster'
    ? subject.id
    : !subject && tab === 'search' ? (selectedClusterId || null) : null;
  if (personScope !== null) params.set('person_id', String(personScope));
  if (clusterScope !== null) params.set('cluster_id', String(clusterScope));
  return params.toString();
};

/** A changed asset read back: its detail, or `'gone'` when the server no longer has it (404). */
export type ChangedAssetDetail = PhotoAssetDetail | 'gone';

/**
 * The events of one 300 ms batch, as every part of the view receives them.
 * Each part looks only at the kinds it shows and decides for itself whether
 * to patch what it has or read it again.
 */
export interface PhotoEventBatch {
  events: readonly PhotoEvent[];
  has: (type: PhotoEvent['type']) => boolean;
  changedAssetIds: ReadonlySet<number>;
  isDeleted: (asset: Pick<PhotoAsset, 'id' | 'ino'>) => boolean;
  anyDeleted: boolean;
  /** Anything may have changed (see the `resync` event): every part reads what it shows again. */
  resync: boolean;
  /** The photos whose faces or people changed (`people_changed` of one photo). */
  peopleChangedAssetIds: ReadonlySet<number>;
  /**
   * The changed assets, read once for the whole batch however many parts
   * ask: the gallery, a person's photos and the open preview all want the
   * same `GET assets/:id`. An asset that failed to read for another reason
   * is left out.
   */
  details: () => Promise<ReadonlyMap<number, ChangedAssetDetail>>;
}

/** Reads one asset back: its detail, `'gone'` for a 404, `null` for any other failure. */
export type ChangedAssetFetcher = (assetId: number) => Promise<ChangedAssetDetail | null>;

export const createPhotoEventBatch = (
  events: readonly PhotoEvent[],
  fetchDetail: ChangedAssetFetcher,
): PhotoEventBatch => {
  const types = new Set(events.map((event) => event.type));
  const changedAssetIds = new Set<number>();
  const peopleChangedAssetIds = new Set<number>();
  const deletedAssetIds = new Set<number>();
  const deletedInos = new Set<number>();
  for (const event of events) {
    if (event.type === 'asset_changed') changedAssetIds.add(event.asset_id);
    if (event.type === 'people_changed' && typeof event.asset_id === 'number') peopleChangedAssetIds.add(event.asset_id);
    if (event.type === 'asset_deleted') {
      deletedAssetIds.add(event.asset_id);
      deletedInos.add(event.ino);
    }
  }
  let details: Promise<ReadonlyMap<number, ChangedAssetDetail>> | null = null;
  return {
    events,
    has: (type) => types.has(type),
    changedAssetIds,
    isDeleted: (asset) => deletedAssetIds.has(asset.id) || deletedInos.has(asset.ino),
    anyDeleted: deletedAssetIds.size > 0,
    resync: types.has('resync'),
    peopleChangedAssetIds,
    details: () => {
      details ??= Promise.all(
        Array.from(changedAssetIds, async (assetId) => [assetId, await fetchDetail(assetId)] as const),
      ).then((read) => new Map(
        read.filter((entry): entry is readonly [number, ChangedAssetDetail] => entry[1] !== null),
      ));
      return details;
    },
  };
};

type PhotoEventSubscriber = (batch: PhotoEventBatch) => void;

type PhotoAssetPatchSubscriber = (asset: PhotoAsset) => void;

/**
 * Hands each batch to every part of the view that is mounted when it
 * arrives. Also carries the changes the view makes itself (a preview asked
 * for again), so every list showing that photo can put the new state in.
 */
export class PhotoEventHub {
  private subscribers = new Set<PhotoEventSubscriber>();
  private patchSubscribers = new Set<PhotoAssetPatchSubscriber>();

  subscribe(subscriber: PhotoEventSubscriber) {
    this.subscribers.add(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  publish(batch: PhotoEventBatch) {
    for (const subscriber of this.subscribers) subscriber(batch);
  }

  subscribePatches(subscriber: PhotoAssetPatchSubscriber) {
    this.patchSubscribers.add(subscriber);
    return () => {
      this.patchSubscribers.delete(subscriber);
    };
  }

  /** The view changed this asset: lists merge it into the row they have. */
  publishPatch(asset: PhotoAsset) {
    for (const subscriber of this.patchSubscribers) subscriber(asset);
  }
}

/** Merges a patch into a list, leaving rows for other assets as they are. */
export const patchAssetIn = (items: PhotoAsset[], patch: PhotoAsset) => (
  items.some((item) => item.id === patch.id)
    ? items.map((item) => (item.id === patch.id ? { ...item, ...patch } : item))
    : items
);

export const PhotoEventsContext = createContext<PhotoEventHub | null>(null);

/**
 * Receive the photo events while mounted. The handler may change on every
 * render (it reads the current filters); the subscription does not (PA-278:
 * resubscribing dropped the events batched in between).
 *
 * The parts drawn inside the view find the stream through the context. The
 * view itself renders that context, so it passes its own stream (`from`).
 */
export const usePhotoEvents = (handler: PhotoEventSubscriber, from?: PhotoEventHub) => {
  const fromContext = useContext(PhotoEventsContext);
  const hub = from ?? fromContext;
  if (!hub) throw new Error('usePhotoEvents is used outside the photos view');
  const onBatch = useEffectEvent(handler);
  useEffect(() => hub.subscribe((batch) => onBatch(batch)), [hub]);
};

/** Receive the changes the view makes to an asset itself (see `PhotoEventHub.publishPatch`). */
export const usePhotoAssetPatches = (handler: PhotoAssetPatchSubscriber, from?: PhotoEventHub) => {
  const fromContext = useContext(PhotoEventsContext);
  const hub = from ?? fromContext;
  if (!hub) throw new Error('usePhotoAssetPatches is used outside the photos view');
  const onPatch = useEffectEvent(handler);
  useEffect(() => hub.subscribePatches((asset) => onPatch(asset)), [hub]);
};
