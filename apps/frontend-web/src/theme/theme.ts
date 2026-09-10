/**
 * Theme preference resolution, kept free of React so the pre-paint bootstrap in
 * index.html and the provider agree on one set of rules.
 */

export const THEME_PREFERENCES = ['system', 'light', 'dark'] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'rag-theme';

/**
 * What 'system' resolves to when the device tells us nothing. Everyone used
 * this app on a fixed dark shell before light existed, so silence keeps the
 * look they know - but silence is the only case that lands here.
 */
export const DEFAULT_THEME: ResolvedTheme = 'dark';

/** Both sides are asked, so "no answer" stays distinguishable from "dark". */
const DARK_QUERY = '(prefers-color-scheme: dark)';
const LIGHT_QUERY = '(prefers-color-scheme: light)';

export const isThemePreference = (value: unknown): value is ThemePreference =>
  typeof value === 'string' && (THEME_PREFERENCES as readonly string[]).includes(value);

/** Reads the stored preference. Storage can throw (private mode, blocked site data). */
export const readStoredPreference = (): ThemePreference => {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
};

export const writeStoredPreference = (preference: ThemePreference) => {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    /* Persisting is a convenience; the in-memory choice still applies. */
  }
};

/** Guards every call: matchMedia is missing in old WebViews and can throw on a malformed query. */
const matches = (query: string): boolean => {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  } catch {
    return false;
  }
};

/**
 * Reads the device appearance.
 *
 * Asks the dark and light queries separately instead of treating "not light"
 * as dark. A browser that does not implement the feature - or reports the
 * legacy `no-preference` - answers false to *both*, and the old one-sided test
 * read that silence as a device that had asked for dark. Now silence falls back
 * to DEFAULT_THEME explicitly and a real answer is always honoured.
 */
export const systemTheme = (): ResolvedTheme => {
  if (matches(DARK_QUERY)) return 'dark';
  if (matches(LIGHT_QUERY)) return 'light';
  return DEFAULT_THEME;
};

/**
 * Subscribes to device appearance changes, returning an unsubscribe.
 *
 * Watches both queries for the same reason systemTheme asks both, and keeps the
 * MediaQueryList objects alive in the closure - WebKit collects an unreferenced
 * list and silently stops delivering events. `addListener` is the fallback for
 * Safari 13 and older WebViews, where `addEventListener` on a MediaQueryList
 * throws; letting that throw would take down the commit that subscribed.
 */
export const watchSystemTheme = (onChange: () => void): (() => void) => {
  if (typeof window.matchMedia !== 'function') return () => {};

  const lists = [DARK_QUERY, LIGHT_QUERY].map((query) => {
    try {
      return window.matchMedia(query);
    } catch {
      return null;
    }
  });

  const detach = lists.map((list) => {
    if (!list) return () => {};
    if (typeof list.addEventListener === 'function') {
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    }
    if (typeof list.addListener === 'function') {
      list.addListener(onChange);
      return () => list.removeListener(onChange);
    }
    return () => {};
  });

  return () => detach.forEach((off) => off());
};

export const resolveTheme = (preference: ThemePreference): ResolvedTheme =>
  preference === 'system' ? systemTheme() : preference;

/**
 * Stamps the resolved theme on <html>. The attribute - not a class - is what
 * index.css keys its token blocks off, at any depth, so a viewer subtree can
 * pin itself dark with the same attribute.
 */
export const applyTheme = (theme: ResolvedTheme) => {
  document.documentElement.dataset.theme = theme;
};
