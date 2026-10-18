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

import { currentUrl, historyMark, markId, markRecord, pushEntry, replaceEntry, setQuery } from '../../router';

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
  /**
   * A preview entry: the person or face cluster (`person:12`) the photo was
   * opened over. A shared gallery has no query to keep it in, so Back to this
   * entry reads it here.
   */
  subject?: string;
}

const photoUiMark = historyMark<PhotoUiHistoryEntry>(PHOTO_UI_HISTORY_KEY, (raw) => {
  const entry = markRecord(raw);
  if (
    (entry?.kind !== 'preview' && entry?.kind !== 'person')
    || typeof entry.id !== 'string'
    || typeof entry.target !== 'string'
    || typeof entry.pathname !== 'string'
  ) {
    return null;
  }
  return entry as unknown as PhotoUiHistoryEntry;
});

export const getPhotoUiHistoryEntry = (): PhotoUiHistoryEntry | null => photoUiMark.read();

export const writePhotoUiHistoryEntry = (
  method: 'push' | 'replace',
  kind: PhotoUiHistoryKind,
  target: string,
  url: URL,
  extra: Pick<PhotoUiHistoryEntry, 'returnTab' | 'subject'> = {},
) => {
  const entry: PhotoUiHistoryEntry = {
    kind,
    id: markId(kind),
    target,
    pathname: url.pathname,
    ...(extra.returnTab ? { returnTab: extra.returnTab } : {}),
    ...(extra.subject ? { subject: extra.subject } : {}),
  };
  if (method === 'push') pushEntry(url, photoUiMark.set(entry));
  else replaceEntry(url, photoUiMark.set(entry));
  return entry;
};

export const updatePhotoUiHistoryTarget = (kind: PhotoUiHistoryKind, target: string) => {
  const entry = getPhotoUiHistoryEntry();
  if (!entry || entry.kind !== kind || entry.target === target) return;
  replaceEntry(null, photoUiMark.set({ ...entry, target }));
};

// 人物グループのフォルダを開いている間の目印 (PeopleWorkspace)。
const personGroupMark = historyMark<number>('__ragPersonGroup', (raw) => (
  typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : null
));

/** The person group whose folder the history entry has open, if any. */
export const getPersonGroupHistoryId = (state?: unknown) => personGroupMark.read(state);

export const writePersonGroupHistoryId = (method: 'push' | 'replace', groupId: number) => {
  if (method === 'push') pushEntry(null, personGroupMark.set(groupId));
  else replaceEntry(null, personGroupMark.set(groupId));
};

/**
 * Forget the open folder on this entry. A person opened from a folder pushes
 * an entry that copies the marker, so a tab click from there would otherwise
 * open the people tab on that folder.
 */
export const clearPersonGroupHistory = () => personGroupMark.clear();

export const setPhotoIdInUrl = (assetId: number | null) => {
  setQuery({ [PHOTO_QUERY_PARAM]: assetId != null ? String(assetId) : null });
};

/** Puts `search` in the URL in place of the current query, keeping the history entry. */
export const replaceUrlSearch = (search: string) => {
  const url = currentUrl();
  url.search = search;
  replaceEntry(url);
};

export const clearPhotoUiHistoryEntry = () => photoUiMark.clear();

export const normalizeWheelDelta = (event: WheelEvent) => {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return event.deltaY * 24;
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    const pageHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
    return event.deltaY * pageHeight;
  }
  return event.deltaY;
};
