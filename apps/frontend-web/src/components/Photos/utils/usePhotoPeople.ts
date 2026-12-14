import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { readAllPages, readError } from '../photoShared';
import type { FaceCluster, PhotoPerson } from '../photoTypes';
import { usePhotoEvents, type PhotoEventHub } from '../photoEvents';
import { listFaceClusters, listPeople } from '../photoPeopleApi';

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
      const [peopleList, clusterList] = await Promise.all([
        listPeople(shareToken),
        readAllPages<FaceCluster>(async (offset) => {
          const page = await listFaceClusters(offset, 300, shareToken);
          return { items: page.clusters, nextOffset: page.next_offset, hasMore: page.has_more };
        }),
      ]);
      setPeople(peopleList);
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
    if (batch.has('people_changed') || batch.anyDeleted || batch.has('scan_completed') || batch.resync) void reload();
  }, hub);

  return { people, clusters, loaded, reload };
};
