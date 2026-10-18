import { currentQuery, currentUrl, pushEntry, replaceEntry } from '../../router';

const ALBUM_QUERY_PARAM = 'album';

export const getAlbumIdFromUrl = () => {
  const raw = currentQuery().get(ALBUM_QUERY_PARAM);
  if (!raw || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

export const setAlbumIdInUrl = (albumId: number | null, push = false) => {
  const url = currentUrl();
  if (albumId == null) {
    url.searchParams.delete(ALBUM_QUERY_PARAM);
  } else {
    url.searchParams.set(ALBUM_QUERY_PARAM, String(albumId));
    url.searchParams.delete('person');
    url.searchParams.delete('cluster');
  }
  if (push) pushEntry(url);
  else replaceEntry(url);
};
