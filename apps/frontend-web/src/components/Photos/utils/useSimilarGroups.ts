import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, apiUrl, routes } from '../../../lib/api';
import { photoListPage, readError } from '../photoShared';
import type { SimilarityGroup } from '../photoTypes';
import { usePhotoEvents, type PhotoEventHub } from '../photoEvents';

/**
 * The groups of look-alike photos waiting for a decision: the first page,
 * which is what the similar tab shows and what the header counts. Deleting
 * duplicates prunes them here at once (`setGroups`) and reads them again.
 */
export const useSimilarGroups = (shareToken: string | undefined, hub: PhotoEventHub, onError: (message: string) => void) => {
  const { t } = useTranslation();
  const [groups, setGroups] = useState<SimilarityGroup[]>([]);
  const [readCount, setReadCount] = useState(0);
  // Only the newest read may write: an older answer must not replace a newer one.
  const requestRef = useRef(0);

  useEffect(() => {
    const request = ++requestRef.current;
    apiClient
      .get(apiUrl(routes.photoSimilarityGroups, { share: shareToken }), { params: { status: 'pending', limit: 80 } })
      .then(({ data }) => {
        if (request === requestRef.current) setGroups(photoListPage<SimilarityGroup>(data, 'groups').items);
      })
      .catch((e: unknown) => {
        if (request === requestRef.current) onError(readError(e, t('photos.errors.loadSimilarGroups')));
      });
  }, [shareToken, onError, readCount, t]);

  const reload = useCallback(() => setReadCount((count) => count + 1), []);

  usePhotoEvents((batch) => {
    if (batch.has('similarity_changed') || batch.anyDeleted || batch.has('scan_completed') || batch.resync) reload();
  }, hub);

  return { groups, setGroups, reload };
};
