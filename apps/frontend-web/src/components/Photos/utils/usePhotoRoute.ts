import { useEffect, useRef, useState } from 'react';
import useEventCallback from '../../../hooks/useEventCallback';
import { getAlbumIdFromUrl, setAlbumIdInUrl } from '../albumShared';
import { clearPlacesDetailHistory } from '../placesShared';
import {
  isPhotoTab,
  searchWithSubject,
  subjectFromLocation,
  subjectTarget,
  subjectUrl,
  type PhotoSubject,
  type PhotoTab,
} from '../photoRoute';
import {
  clearPersonGroupHistory,
  clearPhotoUiHistoryEntry,
  getPhotoUiHistoryEntry,
  replaceUrlSearch,
  updatePhotoUiHistoryTarget,
  writePhotoUiHistoryEntry,
  type PhotoUiHistoryEntry,
} from '../photoUiHistory';

const currentPersonEntry = (): PhotoUiHistoryEntry | null => {
  const entry = getPhotoUiHistoryEntry();
  return entry?.kind === 'person' ? entry : null;
};

/**
 * Where the photos view is: the tab, and the person or face cluster whose
 * photos are open. Both come from the URL and the history entry, so Back and
 * Forward move between them and a reload opens the same place.
 *
 * The photo open over the view is not here: the lightbox keeps its own entry
 * and listens for Back itself.
 */
export const usePhotoRoute = (isShared: boolean) => {
  // A shared gallery keeps the subject in the history entry rather than the
  // query; read here, a reload there opens on the person instead of reading
  // the timeline first and then switching.
  const [subject, setSubject] = useState<PhotoSubject | null>(
    () => subjectFromLocation(getPhotoUiHistoryEntry(), window.location.search, isShared),
  );
  const [tab, setTab] = useState<PhotoTab>(() => {
    if (subject) return 'people';
    return !isShared && getAlbumIdFromUrl() != null ? 'albums' : 'timeline';
  });
  // Moves on every tab click: the albums, people and places views are keyed
  // by it, so a click on the tab they are on starts them over.
  const [navigationResetToken, setNavigationResetToken] = useState(0);
  // The person entry the view is on: Back out of it returns to the tab it was opened from.
  const personEntryRef = useRef<PhotoUiHistoryEntry | null>(currentPersonEntry());

  useEffect(() => {
    const currentEntry = getPhotoUiHistoryEntry();
    if (subject && currentEntry?.kind === 'person' && currentEntry.id === personEntryRef.current?.id) {
      updatePhotoUiHistoryTarget('person', subjectTarget(subject));
    }
    if (!isShared) replaceUrlSearch(searchWithSubject(window.location.search, subject));
  }, [subject, isShared]);

  useEffect(() => {
    const onPopState = () => {
      const currentEntry = getPhotoUiHistoryEntry();
      const current = currentEntry?.pathname === window.location.pathname ? currentEntry : null;
      // Leaving a person for an entry that is not one: go back to the tab
      // the person was opened from.
      const returnTab = personEntryRef.current?.returnTab;
      const next = subjectFromLocation(current, window.location.search, isShared);
      setSubject(next);
      if (next) setTab('people');
      else if (isPhotoTab(returnTab)) setTab(returnTab);

      if (current?.kind === 'person') personEntryRef.current = current;
      else if (current?.kind !== 'preview') personEntryRef.current = null;
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [isShared]);

  /**
   * Opens a person or face cluster: a new entry (Back returns to where it was
   * opened from), or the entry already on it. `replace` puts it in place of
   * the current entry: a face clicked in the preview leaves the preview's
   * entry for the person's.
   */
  const openSubject = useEventCallback((next: PhotoSubject, { replace = false }: { replace?: boolean } = {}) => {
    const target = subjectTarget(next);
    const onIt = currentPersonEntry();
    if (!replace && onIt?.target === target) {
      personEntryRef.current = onIt;
    } else {
      personEntryRef.current = writePhotoUiHistoryEntry(
        replace ? 'replaceState' : 'pushState',
        'person',
        target,
        subjectUrl(window.location.href, next, isShared),
        { returnTab: tab },
      );
    }
    setSubject(next);
    setTab('people');
  });

  /** The open subject became another one in place (a cluster named, a person merged): same entry. */
  const retargetSubject = useEventCallback((next: PhotoSubject) => setSubject(next));

  /** A tab click: leaves any person, folder, place or album for the tab's start. */
  const openTab = useEventCallback((next: PhotoTab) => {
    setSubject(null);
    personEntryRef.current = null;
    if (!isShared) {
      replaceUrlSearch(searchWithSubject(window.location.search, null));
      setAlbumIdInUrl(null);
    }
    clearPhotoUiHistoryEntry();
    clearPlacesDetailHistory();
    clearPersonGroupHistory();
    setNavigationResetToken((current) => current + 1);
    setTab(next);
  });

  /** Photos just added to an album: show the album. */
  const openAlbum = useEventCallback((albumId: number) => {
    setSubject(null);
    replaceUrlSearch(searchWithSubject(window.location.search, null));
    setAlbumIdInUrl(albumId);
    setTab('albums');
  });

  return { tab, subject, navigationResetToken, openSubject, retargetSubject, openTab, openAlbum };
};
