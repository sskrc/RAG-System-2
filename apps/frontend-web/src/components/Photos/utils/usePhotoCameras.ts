import { useApiResource } from '../../../hooks/useApiResource';
import { apiUrl, routes } from '../../../lib/api';
import { usePhotoEvents, type PhotoEventHub } from '../photoEvents';

/** One camera the photos were taken with, and how many. */
export interface PhotoCameraOption {
  key: string;
  label: string;
  search_text: string;
  asset_count: number;
}

const NO_CAMERAS: PhotoCameraOption[] = [];

/**
 * The cameras the photos were taken with: suggestions for the search's camera
 * filter. Optional: without them the text filter still works.
 */
export const usePhotoCameras = (shareToken: string | undefined, hub?: PhotoEventHub): PhotoCameraOption[] => {
  const cameras = useApiResource<PhotoCameraOption[]>(apiUrl(routes.photoCameras, { share: shareToken }));

  usePhotoEvents((batch) => {
    if (batch.has('scan_completed') || batch.resync || batch.changedAssetIds.size > 0 || batch.anyDeleted) cameras.refresh();
  }, hub);

  return Array.isArray(cameras.data) ? cameras.data : NO_CAMERAS;
};
