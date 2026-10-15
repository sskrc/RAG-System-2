import {
  CLUSTER_QUERY_PARAM,
  PERSON_QUERY_PARAM,
  PHOTO_QUERY_PARAM,
  type PhotoUiHistoryEntry,
} from './photoUiHistory';

/**
 * Where the photos view is: which tab, and which person or face cluster is
 * open. Pure, so the rules for reading it back from a URL and a history
 * entry can be tested without a browser.
 */

export type PhotoTab = 'timeline' | 'albums' | 'people' | 'search' | 'similar' | 'places';
export const PHOTO_TABS: readonly PhotoTab[] = ['timeline', 'albums', 'people', 'search', 'similar', 'places'];
export const isPhotoTab = (value: unknown): value is PhotoTab => PHOTO_TABS.includes(value as PhotoTab);

/**
 * The person or face cluster whose photos are open. One value: the view used
 * to keep a person id and a cluster id side by side, and every writer had to
 * clear the other one.
 */
export interface PhotoSubject {
  kind: 'person' | 'cluster';
  id: number;
}

/** `person:12` / `cluster:7`: the subject's key and its history marker. */
export const subjectTarget = (subject: PhotoSubject) => `${subject.kind}:${subject.id}`;

export const parseSubjectTarget = (target: string | null | undefined): PhotoSubject | null => {
  if (!target) return null;
  const [kind, rawId] = target.split(':', 2);
  const id = Number(rawId);
  if ((kind !== 'person' && kind !== 'cluster') || !Number.isSafeInteger(id) || id <= 0) return null;
  return { kind, id };
};

export const sameSubject = (left: PhotoSubject | null, right: PhotoSubject | null) => (
  left === right || (left !== null && right !== null && left.kind === right.kind && left.id === right.id)
);

const positiveInteger = (raw: string | null): number | null => {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

/** The subject a query names: `?person=` first, else `?cluster=`. */
export const subjectFromSearch = (search: string): PhotoSubject | null => {
  const params = new URLSearchParams(search);
  const personId = positiveInteger(params.get(PERSON_QUERY_PARAM));
  if (personId !== null) return { kind: 'person', id: personId };
  const clusterId = positiveInteger(params.get(CLUSTER_QUERY_PARAM));
  return clusterId !== null ? { kind: 'cluster', id: clusterId } : null;
};

/** `search` naming `subject`, or naming none. Other parameters stay. */
export const searchWithSubject = (search: string, subject: PhotoSubject | null): string => {
  const params = new URLSearchParams(search);
  params.delete(PERSON_QUERY_PARAM);
  params.delete(CLUSTER_QUERY_PARAM);
  if (subject) params.set(subject.kind === 'person' ? PERSON_QUERY_PARAM : CLUSTER_QUERY_PARAM, String(subject.id));
  const next = params.toString();
  return next ? `?${next}` : '';
};

/**
 * The URL a subject opens at, from the page at `href`: the open photo's
 * parameter goes. A shared gallery keeps its URL as it is: it has no query of
 * its own and keeps the subject in the history entry instead.
 */
export const subjectUrl = (href: string, subject: PhotoSubject, isShared: boolean): URL => {
  const url = new URL(href);
  url.searchParams.delete(PHOTO_QUERY_PARAM);
  if (!isShared) url.search = searchWithSubject(url.search, subject);
  return url;
};

/** A link to a subject in the photos tab, for a page outside it (the file preview's faces). */
export const photoSubjectPath = (subject: PhotoSubject) => `/photos${searchWithSubject('', subject)}`;

/**
 * The subject the current entry shows. The owner's gallery names it in the
 * query. A shared gallery reads it from the history entry: a person entry
 * names it, and a photo opened over a person carries the person along.
 */
export const subjectFromLocation = (
  entry: PhotoUiHistoryEntry | null,
  search: string,
  isShared: boolean,
): PhotoSubject | null => {
  if (!isShared) return subjectFromSearch(search);
  if (entry?.kind === 'person') return parseSubjectTarget(entry.target);
  if (entry?.kind === 'preview') return parseSubjectTarget(entry.subject);
  return null;
};

/** The photo the current entry has open: `?photo=`, or the entry's marker in a shared gallery. */
export const previewAssetIdFromLocation = (
  entry: PhotoUiHistoryEntry | null,
  search: string,
  isShared: boolean,
): number | null => {
  if (!isShared) return positiveInteger(new URLSearchParams(search).get(PHOTO_QUERY_PARAM));
  return entry?.kind === 'preview' ? positiveInteger(entry.target) : null;
};
