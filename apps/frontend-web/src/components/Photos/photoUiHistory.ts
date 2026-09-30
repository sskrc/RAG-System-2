/**
 * The open photo / person is reflected in the URL so a browser Back closes
 * the overlay instead of leaving the gallery, and so a link can be shared.
 *
 * `history.state` carries a marker beside the query parameter: without it a
 * Back out of the gallery cannot be told from a Back within it, and the
 * overlay either refuses to close or closes the whole view.
 *
 * Not used by the shared-link gallery, which has no history of its own.
 */

// 開いている写真と人物詳細を URL に反映する (共有ギャラリーでは使わない)。
export const PHOTO_QUERY_PARAM = 'photo';
export const PERSON_QUERY_PARAM = 'person';
export const CLUSTER_QUERY_PARAM = 'cluster';
export const PHOTO_UI_HISTORY_KEY = '__ragPhotoUi';

export type PhotoUiHistoryKind = 'preview' | 'person';

export interface PhotoUiHistoryEntry {
  kind: PhotoUiHistoryKind;
  id: string;
  target: string;
  pathname: string;
  /**
   * A person entry: the gallery tab the person was opened from (the search
   * results, an album, the timeline). Back out of the person returns there,
   * not to the people list (PA-279).
   */
  returnTab?: string;
}

let photoUiHistorySequence = 0;

export const getPhotoUiHistoryEntry = (): PhotoUiHistoryEntry | null => {
  const state = window.history.state;
  if (!state || typeof state !== 'object') return null;
  const candidate = (state as Record<string, unknown>)[PHOTO_UI_HISTORY_KEY];
  if (!candidate || typeof candidate !== 'object') return null;
  const entry = candidate as Partial<PhotoUiHistoryEntry>;
  if (
    (entry.kind !== 'preview' && entry.kind !== 'person')
    || typeof entry.id !== 'string'
    || typeof entry.target !== 'string'
    || typeof entry.pathname !== 'string'
  ) {
    return null;
  }
  return entry as PhotoUiHistoryEntry;
};

export const writePhotoUiHistoryEntry = (
  method: 'pushState' | 'replaceState',
  kind: PhotoUiHistoryKind,
  target: string,
  url: URL,
  returnTab?: string,
) => {
  const entry: PhotoUiHistoryEntry = {
    kind,
    id: `${kind}-${Date.now()}-${++photoUiHistorySequence}`,
    target,
    pathname: url.pathname,
    ...(returnTab ? { returnTab } : {}),
  };
  const currentState = window.history.state;
  const nextState = currentState && typeof currentState === 'object'
    ? { ...currentState, [PHOTO_UI_HISTORY_KEY]: entry }
    : { [PHOTO_UI_HISTORY_KEY]: entry };
  window.history[method](nextState, '', `${url.pathname}${url.search}${url.hash}`);
  return entry;
};

export const updatePhotoUiHistoryTarget = (kind: PhotoUiHistoryKind, target: string) => {
  const entry = getPhotoUiHistoryEntry();
  if (!entry || entry.kind !== kind || entry.target === target) return;
  const currentState = window.history.state as Record<string, unknown>;
  window.history.replaceState(
    {
      ...currentState,
      [PHOTO_UI_HISTORY_KEY]: { ...entry, target },
    },
    '',
    `${window.location.pathname}${window.location.search}${window.location.hash}`,
  );
};

// 人物グループのフォルダを開いている間の目印 (PeopleWorkspace)。
const PERSON_GROUP_HISTORY_KEY = '__ragPersonGroup';

/** The person group whose folder the history entry has open, if any. */
export const getPersonGroupHistoryId = (state: unknown = window.history.state) => {
  if (!state || typeof state !== 'object') return null;
  const groupId = (state as Record<string, unknown>)[PERSON_GROUP_HISTORY_KEY];
  return typeof groupId === 'number' && Number.isSafeInteger(groupId) && groupId > 0
    ? groupId
    : null;
};

export const writePersonGroupHistoryId = (
  method: 'pushState' | 'replaceState',
  groupId: number,
) => {
  const currentState = window.history.state;
  const nextState = currentState && typeof currentState === 'object'
    ? { ...currentState, [PERSON_GROUP_HISTORY_KEY]: groupId }
    : { [PERSON_GROUP_HISTORY_KEY]: groupId };
  window.history[method](
    nextState,
    '',
    `${window.location.pathname}${window.location.search}${window.location.hash}`,
  );
};

/**
 * Forget the open folder on this entry. A person opened from a folder pushes
 * an entry that copies the marker, so a tab click from there would otherwise
 * open the people tab on that folder.
 */
export const clearPersonGroupHistory = () => {
  const currentState = window.history.state;
  if (!currentState || typeof currentState !== 'object') return;
  if (!(PERSON_GROUP_HISTORY_KEY in currentState)) return;
  const nextState = { ...(currentState as Record<string, unknown>) };
  delete nextState[PERSON_GROUP_HISTORY_KEY];
  window.history.replaceState(
    nextState,
    '',
    `${window.location.pathname}${window.location.search}${window.location.hash}`,
  );
};

export const getPositiveIntegerQueryParam = (param: string): number | null => {
  const raw = new URLSearchParams(window.location.search).get(param);
  if (!raw || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

export const getPhotoIdFromUrl = () => getPositiveIntegerQueryParam(PHOTO_QUERY_PARAM);

export const getPhotoSubjectFromUrl = () => {
  const personId = getPositiveIntegerQueryParam(PERSON_QUERY_PARAM);
  return {
    personId,
    clusterId: personId == null ? getPositiveIntegerQueryParam(CLUSTER_QUERY_PARAM) : null,
  };
};

export const setPhotoIdInUrl = (assetId: number | null) => {
  const url = new URL(window.location.href);
  if (assetId != null) {
    url.searchParams.set(PHOTO_QUERY_PARAM, String(assetId));
  } else {
    url.searchParams.delete(PHOTO_QUERY_PARAM);
  }
  const next = `${url.pathname}${url.search}${url.hash}`;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (next !== current) {
    window.history.replaceState(window.history.state, '', next);
  }
};

export const setPhotoSubjectInUrl = (personId: number | null, clusterId: number | null) => {
  const url = new URL(window.location.href);
  if (personId != null) {
    url.searchParams.set(PERSON_QUERY_PARAM, String(personId));
    url.searchParams.delete(CLUSTER_QUERY_PARAM);
  } else if (clusterId != null) {
    url.searchParams.delete(PERSON_QUERY_PARAM);
    url.searchParams.set(CLUSTER_QUERY_PARAM, String(clusterId));
  } else {
    url.searchParams.delete(PERSON_QUERY_PARAM);
    url.searchParams.delete(CLUSTER_QUERY_PARAM);
  }
  const next = `${url.pathname}${url.search}${url.hash}`;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (next !== current) {
    window.history.replaceState(window.history.state, '', next);
  }
};

export const clearPhotoUiHistoryEntry = () => {
  const currentState = window.history.state;
  if (!currentState || typeof currentState !== 'object') return;
  if (!(PHOTO_UI_HISTORY_KEY in currentState)) return;
  const nextState = { ...(currentState as Record<string, unknown>) };
  delete nextState[PHOTO_UI_HISTORY_KEY];
  window.history.replaceState(
    nextState,
    '',
    `${window.location.pathname}${window.location.search}${window.location.hash}`,
  );
};

export const normalizeWheelDelta = (event: WheelEvent) => {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return event.deltaY * 24;
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    const pageHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
    return event.deltaY * pageHeight;
  }
  return event.deltaY;
};
