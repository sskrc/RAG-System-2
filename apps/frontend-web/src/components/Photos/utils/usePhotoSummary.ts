import { useApiResource } from '../../../hooks/useApiResource';
import { apiUrl, routes } from '../../../lib/api';
import { usePhotoEvents, type PhotoEventHub } from '../photoEvents';

interface PhotoSummaryResponse {
  asset_count?: number;
  similarity_enabled?: boolean;
}

export interface PhotoSummary {
  /** How many photos there are. Null until (or unless) the server answers: the header then counts what is loaded. */
  assetCount: number | null;
  /**
   * Whether similar photos are grouped. Null until the server answers; the
   * "similar" tab shows meanwhile, since grouping is on unless turned off.
   */
  similarityEnabled: boolean | null;
}

/** What the header says of the whole gallery. */
export const usePhotoSummary = (shareToken: string | undefined, hub: PhotoEventHub): PhotoSummary => {
  const summary = useApiResource<PhotoSummaryResponse>(apiUrl(routes.photoSummary, { share: shareToken }));

  usePhotoEvents((batch) => {
    if (
      batch.has('scan_completed')
      || batch.resync
      || batch.changedAssetIds.size > 0
      || batch.has('assets_moved')
      || batch.anyDeleted
    ) summary.refresh();
  }, hub);

  const count = summary.data?.asset_count;
  const similarity = summary.data?.similarity_enabled;
  return {
    assetCount: typeof count === 'number' && Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : null,
    similarityEnabled: typeof similarity === 'boolean' ? similarity : null,
  };
};
