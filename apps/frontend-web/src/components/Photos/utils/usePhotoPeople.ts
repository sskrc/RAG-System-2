import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, apiUrl, routes } from '../../../lib/api';
import { photoListPage, readAllPages, readError } from '../photoShared';
import type { FaceCluster, PhotoPerson } from '../photoTypes';
import { usePhotoEvents, type PhotoEventHub } from '../photoEvents';

/**
 * The people and face clusters, read when the view opens and again when the
 * server says faces changed, a photo went, or a scan finished.
 */
export const usePhotoPeople = (shareToken: string | undefined, hub: PhotoEventHub, onError: (message: string) => void) => {
  const { t } = useTranslation();
  const [people, setPeople] = useState<PhotoPerson[]>([]);
  const [clusters, setClusters] = useState<FaceCluster[]>([]);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    try {
      const [peopleRes, clusterList] = await Promise.all([
        apiClient.get(apiUrl(routes.photoPeople, { share: shareToken })),
        readAllPages<FaceCluster>(async (offset) => {
          const { data } = await apiClient.get(apiUrl(routes.photoFaceClusters, { share: shareToken }), { params: { limit: 300, offset } });
          return photoListPage<FaceCluster>(data, 'clusters');
        }),
      ]);
      setPeople(Array.isArray(peopleRes.data) ? peopleRes.data : []);
      setClusters(clusterList);
    } catch (e: unknown) {
      onError(readError(e, t('photos.errors.loadPeople')));
    } finally {
      setLoaded(true);
    }
  }, [shareToken, onError, t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  usePhotoEvents((batch) => {
    if (batch.has('people_changed') || batch.anyDeleted || batch.has('scan_completed')) void reload();
  }, hub);

  return { people, clusters, loaded, reload };
};
