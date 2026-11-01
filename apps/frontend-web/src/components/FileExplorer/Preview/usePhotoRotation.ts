import { useRef, useState } from 'react';
import { apiFetch, apiUrl, routes } from '../../../lib/api';
import useEventCallback from '@rag-system/ui-kit/hooks/useEventCallback';

interface RotationSession {
  /** The file the turns were made on: another file starts with none. */
  fileUuid: string;
  degrees: number;
  rotating: boolean;
  /** The photo's orientation before this session's first turn. */
  baseOrientation: string | null;
  /** The preview URL showing when the first turn was made. */
  frozenPreviewUrl: string | null;
}

interface UsePhotoRotationOptions {
  fileUuid: string;
  /** A shared file cannot be rotated. */
  allowed: boolean;
  /** The orientation the photo has now (from its library record), read at the first turn. */
  getBaseOrientation: () => string | null;
  /** The preview the viewer shows when nothing has been turned. */
  readyPreviewUrl: string | null;
}

const normalize = (degrees: number) => ((degrees % 360) + 360) % 360;

/**
 * Turning a photo by 90°. The turn is drawn at once as a CSS transform on the
 * bytes already loaded; the delta goes to the server in the background, which
 * rewrites the original's EXIF tag and makes the derivatives again. Nothing is
 * read back in this session: the next natural load shows the server's result.
 *
 * - One turn at a time, whichever control asks (the buttons, r / Shift+R, the
 *   pinch): the guard used to sit in front of the buttons and keys only, so a
 *   pinch could send a second request while the first was out (PA-149).
 *   `rotateBy` says whether it took the turn, so a gesture can settle back.
 * - A failed turn is taken back, while the same file is open.
 * - After the first turn the preview URL stays the one that was showing.
 *   Rotation makes new derivatives, and the photo events bring a new versioned
 *   preview_url; loading those already-turned bytes under the still-applied
 *   CSS turn would turn the picture twice (and flash a reload).
 * - The info sheet counts this session's turns from the orientation before
 *   them, not from the one it shows now: a refreshed detail already includes
 *   the turns, and adding them again doubled them (PA-148).
 *
 * Kept per file: opening another file starts with no turns, without a reset.
 */
export const usePhotoRotation = ({ fileUuid, allowed, getBaseOrientation, readyPreviewUrl }: UsePhotoRotationOptions) => {
  const [session, setSession] = useState<RotationSession | null>(null);
  const inFlightRef = useRef<string | null>(null);
  const current = session?.fileUuid === fileUuid ? session : null;

  const finish = (uuid: string, failedDelta: number | null) => {
    if (inFlightRef.current === uuid) inFlightRef.current = null;
    setSession((prev) => (prev?.fileUuid === uuid
      ? { ...prev, rotating: false, degrees: failedDelta === null ? prev.degrees : normalize(prev.degrees - failedDelta) }
      : prev));
  };

  const rotateBy = useEventCallback((deltaDegrees: number): boolean => {
    const uuid = fileUuid.trim();
    if (!uuid || uuid === 'root' || !allowed) return false;
    if (inFlightRef.current === uuid) return false;
    inFlightRef.current = uuid;
    const baseOrientation = getBaseOrientation();
    setSession((prev) => {
      const started = prev?.fileUuid === uuid ? prev : null;
      return {
        fileUuid: uuid,
        degrees: normalize((started?.degrees ?? 0) + deltaDegrees),
        rotating: true,
        baseOrientation: started ? started.baseOrientation : baseOrientation,
        frozenPreviewUrl: started ? started.frozenPreviewUrl : readyPreviewUrl,
      };
    });
    apiFetch(apiUrl(routes.fileRotate, { uuid }), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delta_degrees: deltaDegrees }),
      credentials: 'include',
    }).then(
      () => finish(uuid, null),
      (e: unknown) => {
        console.error('Failed to rotate image:', e);
        finish(uuid, deltaDegrees);
      },
    );
    return true;
  });

  return {
    degrees: current?.degrees ?? 0,
    isRotating: current?.rotating ?? false,
    baseOrientation: current?.baseOrientation ?? null,
    rotateBy,
    /** The preview to show: the one frozen at the first turn, else the ready one. */
    previewUrl: current ? current.frozenPreviewUrl : readyPreviewUrl,
  };
};
