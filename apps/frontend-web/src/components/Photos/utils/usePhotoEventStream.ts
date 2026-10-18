import { useEffect, useState } from 'react';
import { EventBatch } from '../../../utils/eventBatch';
import { apiClient, isApiError, apiUrl, routes } from '../../../lib/api';
import { useReconnectingEventSource } from '../../../hooks/useReconnectingEventSource';
import { createPhotoEventBatch, PhotoEventHub, type ChangedAssetDetail, type PhotoEvent } from '../photoEvents';
import type { PhotoAssetDetail } from '../photoTypes';

/**
 * The photos view's one event stream. Events are gathered for 300 ms and
 * handed out as one batch to whatever is mounted then (`usePhotoEvents`).
 *
 * `scopeQuery` tells the server what the view shows (the tab, the open
 * person) so it can leave out the rest; a new scope opens a new connection.
 * A batch still gathering when the scope changes is handed out all the same.
 * A dropped connection comes back (it used to stay down after an HTTP error
 * until the page was reloaded, AR-91).
 */
export const usePhotoEventStream = (shareToken: string | undefined, scopeQuery: string): PhotoEventHub => {
  const [hub] = useState(() => new PhotoEventHub());
  const [batch] = useState(() => new EventBatch<PhotoEvent>());

  const fetchDetail = async (assetId: number): Promise<ChangedAssetDetail | null> => {
    try {
      const { data } = await apiClient.get<PhotoAssetDetail>(apiUrl(routes.photoAsset, { id: assetId }, { share: shareToken }));
      return data;
    } catch (e: unknown) {
      if (isApiError(e) && e.status === 404) return 'gone';
      console.warn('Failed to refresh photo asset:', e);
      return null;
    }
  };

  useReconnectingEventSource({
    url: () => apiUrl(routes.photoEvents, { share: shareToken, query: Object.fromEntries(new URLSearchParams(scopeQuery)) }),
    connectionKey: `${shareToken}?${scopeQuery}`,
    onMessage: (message) => {
      let event: PhotoEvent;
      try {
        event = JSON.parse(message.data) as PhotoEvent;
      } catch (err) {
        console.error('Failed to parse photo event:', err);
        return;
      }
      batch.add(event, (events) => hub.publish(createPhotoEventBatch(events, fetchDetail)));
    },
  });

  useEffect(() => () => batch.cancel(), [batch]);

  return hub;
};
