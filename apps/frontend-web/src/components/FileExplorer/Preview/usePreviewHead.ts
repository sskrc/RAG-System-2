import { useEffect, useState } from 'react';
import { loadPreviewHead, type PreviewHead } from '../utils/previewText';

interface UsePreviewHeadOptions {
  /** The file (and share) on screen: the head belongs to one of these. */
  contentKey: string;
  contentUrl: string;
  /** Something needs the head, and there is a file to read. */
  wanted: boolean;
}

/**
 * The head of the file in the preview, read once per file when something
 * needs it (architecture-review-viewer-sniff-2026-10-18.md): the viewer
 * registry's sniffs, the `.ts` check, and the text, which goes on from it.
 * The `.ts` check read its own head, the `.gb` and `.sch` dispatchers read
 * the whole file, and the text was read again for `acceptsText`. A head
 * kept for another file reads as "not read yet", without a reset.
 */
export const usePreviewHead = ({ contentKey, contentUrl, wanted }: UsePreviewHeadOptions) => {
  // `head: null`: the read failed.
  const [read, setRead] = useState<{ contentKey: string; head: PreviewHead | null } | null>(null);
  const current = read?.contentKey === contentKey ? read : null;

  const readKey = read?.contentKey;
  useEffect(() => {
    if (!wanted || readKey === contentKey) return;
    const controller = new AbortController();
    loadPreviewHead(contentUrl, { signal: controller.signal })
      .then((head) => {
        if (!controller.signal.aborted) setRead({ contentKey, head });
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        console.error('Failed to read the head of the file:', e);
        setRead({ contentKey, head: null });
      });
    return () => controller.abort();
  }, [contentKey, contentUrl, readKey, wanted]);

  return {
    head: current?.head ?? null,
    failed: current !== null && current.head === null,
    pending: wanted && current === null,
  };
};
