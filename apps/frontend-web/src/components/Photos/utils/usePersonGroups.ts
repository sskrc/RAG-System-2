import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { readError } from '../photoShared';
import type { PersonGroup } from '../peopleTypes';
import { listPersonGroups } from '../photoPeopleApi';
import { usePhotoEvents } from '../photoEvents';

/**
 * The person folders, read once when the view opens and again after each
 * change. A shared gallery has no folders (no public route for them): it
 * reads nothing and counts as loaded, so a folder id in the history closes
 * at once (PA-255).
 *
 * They are also read again when the people change on another screen, or the
 * photos' stream says it may have missed something (live-sync-photos-2026-12-15.md
 * P4): quietly, without the spinner, and a failure keeps what is shown.
 *
 * `onError` is the view's one error line: a read clears it when it starts
 * and fills it when it fails, so an action that failed sets its message
 * after the read it triggers.
 */
export const usePersonGroups = (
  available: boolean,
  onError: (message: string | null) => void,
) => {
  const { t } = useTranslation();
  const [groups, setGroups] = useState<PersonGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) {
      setLoading(true);
      onError(null);
    }
    try {
      setGroups(await listPersonGroups());
      setLoaded(true);
    } catch (error: unknown) {
      if (!quiet) onError(readError(error, t('photos.peopleWorkspace.errors.loadGroups')));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [onError, t]);

  usePhotoEvents((batch) => {
    if (available && loaded && (batch.has('people_changed') || batch.resync)) void load(true);
  });

  useEffect(() => {
    if (available && !loaded) void load();
  }, [available, loaded, load]);

  const reload = useCallback(async () => {
    if (available) await load();
  }, [available, load]);

  return { groups, loading, loaded: loaded || !available, reload };
};
