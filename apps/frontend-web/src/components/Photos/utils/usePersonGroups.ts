import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '../../../lib/api';
import { readError } from '../photoShared';
import type { PersonGroup } from '../peopleTypes';

/**
 * The person folders, read once when the view opens and again after each
 * change. A shared gallery has no folders (no public route for them): it
 * reads nothing and counts as loaded, so a folder id in the history closes
 * at once (PA-255).
 *
 * `onError` is the view's one error line: a read clears it when it starts
 * and fills it when it fails, so an action that failed sets its message
 * after the read it triggers.
 */
export const usePersonGroups = (
  apiBasePath: string,
  available: boolean,
  onError: (message: string | null) => void,
) => {
  const { t } = useTranslation();
  const [groups, setGroups] = useState<PersonGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    onError(null);
    try {
      const { data } = await apiClient.get<PersonGroup[]>(`${apiBasePath}/person-groups`);
      setGroups(Array.isArray(data) ? data : []);
      setLoaded(true);
    } catch (error: unknown) {
      onError(readError(error, t('photos.peopleWorkspace.errors.loadGroups')));
    } finally {
      setLoading(false);
    }
  }, [apiBasePath, onError, t]);

  useEffect(() => {
    if (available && !loaded) void load();
  }, [available, loaded, load]);

  const reload = useCallback(async () => {
    if (available) await load();
  }, [available, load]);

  return { groups, loading, loaded: loaded || !available, reload };
};
