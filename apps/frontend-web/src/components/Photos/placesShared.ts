import { historyMark, markRecord, type HistoryMark } from '../../router';

const PLACES_UI_HISTORY_KEY = '__ragPhotoPlacesUi';

export interface PlacesUiHistoryEntry<Selection> {
  id: string;
  pathname: string;
  selection: Selection;
}

/**
 * The place or map cluster the entry has open on the places tab
 * (PlacesView). Its selection is the view's own type.
 */
export const placesUiMark = <Selection extends { type: string }>(): HistoryMark<PlacesUiHistoryEntry<Selection>> => (
  historyMark(PLACES_UI_HISTORY_KEY, (raw) => {
    const entry = markRecord(raw);
    const selection = markRecord(entry?.selection);
    if (
      typeof entry?.id !== 'string'
      || typeof entry.pathname !== 'string'
      || (selection?.type !== 'place' && selection?.type !== 'cluster')
    ) {
      return null;
    }
    return entry as unknown as PlacesUiHistoryEntry<Selection>;
  })
);

export const clearPlacesDetailHistory = () => placesUiMark().clear();
