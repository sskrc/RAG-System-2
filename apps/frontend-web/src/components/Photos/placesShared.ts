export const PLACES_UI_HISTORY_KEY = '__ragPhotoPlacesUi';

export const clearPlacesDetailHistory = () => {
  const currentState = window.history.state;
  if (!currentState || typeof currentState !== 'object') return;
  if (!(PLACES_UI_HISTORY_KEY in currentState)) return;
  const nextState = { ...(currentState as Record<string, unknown>) };
  delete nextState[PLACES_UI_HISTORY_KEY];
  window.history.replaceState(
    nextState,
    '',
    `${window.location.pathname}${window.location.search}${window.location.hash}`,
  );
};
