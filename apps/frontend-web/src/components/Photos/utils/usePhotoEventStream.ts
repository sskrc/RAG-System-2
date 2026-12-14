import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { EventBatch } from '../../../utils/eventBatch';
import { apiClient, isApiError, apiUrl, routes } from '../../../lib/api';
import { useReconnectingEventSource } from '../../../hooks/useReconnectingEventSource';
import { watchUserNews } from '../../../lib/userNews';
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
  // Whether a connection opened before: the next one (after a drop, or for another tab or person)
  // missed what was said in between.
  const openedRef = useRef(false);
  const add = (event: PhotoEvent) => batch.add(event, (events) => hub.publish(createPhotoEventBatch(events, fetchDetail)));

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
    // A hidden tab gives its connection back; shown again, the reopening reads everything (editor-open-speed-2026-12-15.md S1).
    releaseWhenHidden: true,
    onMessage: (message) => {
      let event: PhotoEvent;
      try {
        event = JSON.parse(message.data) as PhotoEvent;
      } catch (err) {
        console.error('Failed to parse photo event:', err);
        return;
      }
      add(event);
    },
    // Opened again: what was said while it was down, or about the tab the view was not on, is
    // read again by every part (live-sync-photos-2026-12-15.md P2). Every part, the gallery too: on
    // the people and similar tabs, and with a person open, the server leaves out the other photos'
    // changes (`photo_asset_event_matches`). The server says the same when the stream fell behind.
    onOpen: () => {
      if (openedRef.current) add({ type: 'resync' });
      openedRef.current = true;
    },
  });

  useEffect(() => () => batch.cancel(), [batch]);

  // The user's own photo settings changed on another screen (which folders the photos come from):
  // everything is read again (live-sync-photos-2026-12-15.md P7). A share's visitor has none.
  const settingsChanged = useEffectEvent(() => add({ type: 'resync' }));
  useEffect(() => {
    if (shareToken) return undefined;
    return watchUserNews({
      onItem: (item) => {
        if (item.type === 'photos' && item.change === 'settings') settingsChanged();
      },
      // Missed while the user's stream was down: the photo stream's own coming back reads everything.
      onResync: () => undefined,
    });
  }, [shareToken]);

  return hub;
};
