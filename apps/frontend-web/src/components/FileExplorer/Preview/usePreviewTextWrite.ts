import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import useEventCallback from '@rag-system/ui-kit/hooks/useEventCallback';
import { writeFileText } from '../Viewers/Code/writeFileText';

/**
 * The write of the text on screen to its file, for the text editor's save.
 * It is the overlay's own, so a file opened from the chat or the photos
 * saves as one opened from the explorer does; the server decides whether
 * this user may write it, and a refusal shows as a failed save. `onWritten`
 * tells the opener (the explorer reads the row again).
 */
export const usePreviewTextWrite = (fileUuid: string | undefined, onWritten?: () => void) => {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const write = useEventCallback(async (content: string): Promise<boolean> => {
    if (!fileUuid) return false;
    setSaving(true);
    try {
      await writeFileText(fileUuid, content);
      onWritten?.();
      return true;
    } catch (err) {
      console.error('Save failed:', err);
      alert(t('explorer.saveFailed'));
      return false;
    } finally {
      setSaving(false);
    }
  });
  return { write, saving };
};
