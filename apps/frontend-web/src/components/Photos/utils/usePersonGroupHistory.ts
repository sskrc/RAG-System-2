import { useEffect, useState } from 'react';
import useEventCallback from '../../../hooks/useEventCallback';
import { getPersonGroupHistoryId, writePersonGroupHistoryId } from '../photoUiHistory';

/**
 * Which person folder is open, kept in the history entry so Back closes it.
 *
 * Starts from the history entry: Back out of a person opened from a folder
 * lands on the folder's entry, and the people view is mounted afresh there.
 * It used to start closed while the entry still had the folder, so the next
 * Back only closed a folder that was not showing (PA-283).
 */
export const usePersonGroupHistory = () => {
  const [openGroupId, setOpenGroupId] = useState<number | null>(() => getPersonGroupHistoryId());

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      setOpenGroupId(getPersonGroupHistoryId(event.state));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  /** Opens a folder: a new entry from the people list, the same entry from another folder. */
  const show = useEventCallback((groupId: number) => {
    writePersonGroupHistoryId(getPersonGroupHistoryId() == null ? 'pushState' : 'replaceState', groupId);
    setOpenGroupId(groupId);
  });

  const close = useEventCallback(() => {
    setOpenGroupId(null);
    if (getPersonGroupHistoryId() != null) window.history.back();
  });

  return { openGroupId, show, close };
};
