import { useCallback, useEffect, useRef, useState } from 'react';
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

  // Only the newest reading may set the lists: a slow one from before two
  // people were joined would part them again on the screen.
  const requestRef = useRef(0);

  /**
   * The people first, then the unsorted faces page by page: the people are
   * there to open while the faces still come, and when a later page fails.
   */
  const reload = useCallback(async () => {
    const request = ++requestRef.current;
    const current = () => request === requestRef.current;
    try {
      const peopleList = await listPeople(shareToken);
      if (!current()) return;
      setPeople(peopleList);
      setLoaded(true);
      const read: FaceCluster[] = [];
      await readAllPages<FaceCluster>(async (offset) => {
        const page = await listFaceClusters(offset, 300, shareToken);
        if (!current()) return { items: [], nextOffset: 0, hasMore: false };
        read.push(...page.clusters);
        // On a first reading each page shows as it comes; a later one takes
        // the place of the whole list, which would otherwise shrink and grow.
        setClusters((shown) => (shown.length <= read.length || !page.has_more ? [...read] : shown));
        return { items: page.clusters, nextOffset: page.next_offset, hasMore: page.has_more };
      });
    } catch (e: unknown) {
      if (current()) onError(readError(e, t('photos.errors.loadPeople')));
    } finally {
      if (current()) setLoaded(true);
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
