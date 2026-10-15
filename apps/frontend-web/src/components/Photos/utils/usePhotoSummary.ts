import { useApiResource } from '../../../hooks/useApiResource';
import { usePhotoEvents, type PhotoEventHub } from '../photoEvents';

interface PhotoSummaryResponse {
  asset_count?: number;
}

/**
 * How many photos there are, for the header. Null until (or unless) the
 * server answers: the header then counts what is loaded.
 */
export const usePhotoSummary = (apiBasePath: string, hub: PhotoEventHub): number | null => {
  const summary = useApiResource<PhotoSummaryResponse>(`${apiBasePath}/summary`);

  usePhotoEvents((batch) => {
    if (
      batch.has('scan_completed')
      || batch.changedAssetIds.size > 0
      || batch.has('assets_moved')
      || batch.anyDeleted
    ) summary.refresh();
  }, hub);

  const count = summary.data?.asset_count;
  return typeof count === 'number' && Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : null;
};
