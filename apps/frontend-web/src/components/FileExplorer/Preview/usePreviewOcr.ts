import { useRef, useState } from 'react';
import { apiFetch } from '../../../lib/api';
import useEventCallback from '../../../hooks/useEventCallback';
import type { PreviewOcrMetadata } from '../utils/ocrRegions';
import type { OcrMetadataStatus } from '../ZoomablePreviewImage';
import { useReadSignal } from '../Viewers/Common/useReadSignal';

interface OcrResult {
  fileUuid: string;
  metadata: PreviewOcrMetadata | null;
  status: OcrMetadataStatus;
}

/**
 * The text recognised in a picture, read when the viewer first asks for it
 * (the OCR overlay is opened), then kept for the rest of the session: going
 * back to a picture does not read it again. Kept per file, so another file
 * starts with nothing read.
 */
export const usePreviewOcr = (fileUuid: string, ocrUrl: string) => {
  const [result, setResult] = useState<OcrResult | null>(null);
  const cacheRef = useRef(new Map<string, PreviewOcrMetadata | null>());
  // Only the newest request may write: an answer for a file left behind must
  // not replace the one for the file on screen.
  const requestIdRef = useRef(0);
  const readSignal = useReadSignal(fileUuid);
  const current = result?.fileUuid === fileUuid ? result : null;

  // `again`: the text was corrected. What is on screen stays until the new
  // answer is here.
  const request = useEventCallback((again?: 'again') => {
    const uuid = fileUuid.trim();
    if (!uuid || uuid === 'root') return;
    const cached = again ? undefined : cacheRef.current.get(uuid);
    if (cached !== undefined) {
      setResult({ fileUuid: uuid, metadata: cached, status: cached ? 'ready' : 'empty' });
      return;
    }
    if (current?.status === 'loading' && !again) return;
    const requestId = ++requestIdRef.current;
    if (!again) setResult({ fileUuid: uuid, metadata: null, status: 'loading' });
    const settle = (metadata: PreviewOcrMetadata | null) => {
      cacheRef.current.set(uuid, metadata);
      if (requestIdRef.current === requestId) setResult({ fileUuid: uuid, metadata, status: metadata ? 'ready' : 'empty' });
    };
    const signal = readSignal();
    apiFetch(ocrUrl, { signal })
      .then(async (response) => {
        if (response.status === 204) return settle(null);
        const text = await response.text();
        settle(text.trim() ? JSON.parse(text) as PreviewOcrMetadata : null);
      })
      .catch((error: unknown) => {
        if (signal.aborted) {
          // Not an answer: coming back to this file may ask again.
          setResult((previous) => (previous?.fileUuid === uuid && previous.status === 'loading' ? null : previous));
          return;
        }
        if (requestIdRef.current === requestId) setResult({ fileUuid: uuid, metadata: null, status: 'error' });
        console.error('Failed to fetch OCR metadata:', error);
      });
  });

  return {
    metadata: current?.metadata ?? null,
    status: current?.status ?? 'idle',
    request: useEventCallback(() => request()),
    reload: useEventCallback(() => request('again')),
  };
};
