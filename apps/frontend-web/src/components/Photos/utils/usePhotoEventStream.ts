import { useEffect, useRef, useState } from 'react';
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
  const pendingRef = useRef<PhotoEvent[]>([]);
  const timerRef = useRef<number | null>(null);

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
      try {
        pendingRef.current.push(JSON.parse(message.data) as PhotoEvent);
      } catch (err) {
        console.error('Failed to parse photo event:', err);
        return;
      }
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const events = pendingRef.current;
        pendingRef.current = [];
        if (events.length > 0) hub.publish(createPhotoEventBatch(events, fetchDetail));
      }, 300);
    },
  });

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  return hub;
};
