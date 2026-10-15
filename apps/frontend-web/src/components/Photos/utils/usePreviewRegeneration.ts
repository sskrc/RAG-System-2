import type React from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, isApiError } from '../../../lib/api';
import useEventCallback from '../../../hooks/useEventCallback';
import { readError, type PhotoAsset } from '../photoShared';
import type { PhotoEventHub } from '../photoEvents';

interface UsePreviewRegenerationOptions {
  apiBasePath: string;
  /** A shared gallery has no route for it (PA-255). */
  enabled: boolean;
  /** Where the new state of the asset goes, for every list that shows it. */
  hub: PhotoEventHub;
  onError: (message: string | null) => void;
}

/**
 * Asking the server to make a photo's preview again, from the retry button
 * on a tile whose preview failed. The tile shows busy at once; the answer (or
 * the failure) is published to every list that shows the photo.
 */
export const usePreviewRegeneration = ({ apiBasePath, enabled, hub, onError }: UsePreviewRegenerationOptions) => {
  const { t } = useTranslation();
  const [regeneratingIds, setRegeneratingIds] = useState<ReadonlySet<number>>(() => new Set());

  const regenerate = useEventCallback(async (asset: PhotoAsset, event?: React.MouseEvent) => {
    event?.preventDefault();
    event?.stopPropagation();
    if (!enabled) return;
    onError(null);
    setRegeneratingIds((prev) => new Set(prev).add(asset.id));
    hub.publishPatch({ ...asset, derivative_status: 'pending', derivative_error: null });
    try {
      const { data } = await apiClient.post<PhotoAsset>(`${apiBasePath}/assets/${asset.id}/preview/regenerate`);
      hub.publishPatch(data);
    } catch (e: unknown) {
      const message = readError(e, t('photos.errors.regeneratePreview'));
      // 403: a photo shared read-only. Nothing was thrown away, so the
      // preview is still what it was (PA-204); only say why.
      const refused = isApiError(e) && e.status === 403;
      hub.publishPatch(refused ? asset : { ...asset, derivative_status: 'error', derivative_error: message });
      onError(message);
    } finally {
      setRegeneratingIds((prev) => {
        const next = new Set(prev);
        next.delete(asset.id);
        return next;
      });
    }
  });

  return { regeneratingIds, regenerate: enabled ? regenerate : null };
};
