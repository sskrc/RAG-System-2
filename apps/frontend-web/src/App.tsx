import { lazy, Suspense, useEffect } from 'react';
import { ShortcutHelp, ShortcutProvider } from './shortcuts';
import ErrorBoundary from './components/common/ErrorBoundary';
import { ThemeProvider } from './theme';
import { ConfigProvider } from './contexts/ConfigProvider';
import { useOptionalConfig } from './contexts/ConfigContext';
import { followViewport } from './hooks/useViewportMetrics';
import i18n, { applyUiLanguage } from './i18n';

const PrivateAppShell = lazy(() => import('./PrivateAppShell'));
const SharedView = lazy(() => import('./pages/SharedView'));

const isBrowserZoomShortcut = (event: KeyboardEvent) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
  return (
    event.key === '+' ||
    event.key === '-' ||
    event.key === '=' ||
    event.key === '0' ||
    event.code === 'Equal' ||
    event.code === 'Minus' ||
    event.code === 'Digit0' ||
    event.code === 'NumpadAdd' ||
    event.code === 'NumpadSubtract'
  );
};

const BrowserZoomGuard = () => {
  useEffect(() => {
    const blockWheelZoom = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
      }
    };

    const blockKeyZoom = (event: KeyboardEvent) => {
      if (isBrowserZoomShortcut(event)) {
        event.preventDefault();
      }
    };

    const blockGestureZoom = (event: Event) => {
      event.preventDefault();
    };

    window.addEventListener('wheel', blockWheelZoom, { passive: false, capture: true });
    window.addEventListener('keydown', blockKeyZoom, { capture: true });
    window.addEventListener('gesturestart', blockGestureZoom, { passive: false, capture: true });
    window.addEventListener('gesturechange', blockGestureZoom, { passive: false, capture: true });
    window.addEventListener('gestureend', blockGestureZoom, { passive: false, capture: true });

    return () => {
      window.removeEventListener('wheel', blockWheelZoom, true);
      window.removeEventListener('keydown', blockKeyZoom, true);
      window.removeEventListener('gesturestart', blockGestureZoom, true);
      window.removeEventListener('gesturechange', blockGestureZoom, true);
      window.removeEventListener('gestureend', blockGestureZoom, true);
    };
  }, []);

  return null;
};

/**
 * What the whole app keeps in step, for the signed-in pages and a share link
 * alike: the UI's language (with the instance's default once the shell
 * settings are in), the page's `lang` and the visible viewport.
 */
const AppShellEffects = () => {
  const instanceLanguage = useOptionalConfig()?.config?.default_language;
  useEffect(() => applyUiLanguage(instanceLanguage), [instanceLanguage]);
  useEffect(() => {
    const follow = (language: string) => { document.documentElement.lang = language; };
    follow(i18n.language);
    i18n.on('languageChanged', follow);
    return () => i18n.off('languageChanged', follow);
  }, []);
  useEffect(() => followViewport(), []);
  return null;
};

function App() {
  const isPublicRoute =
    window.location.pathname.startsWith('/share/') ||
    window.location.pathname.startsWith('/pages/');

  return (
    <>
      <BrowserZoomGuard />
      {/* Wraps both routes: the shared view runs the same explorer and preview
          components, so it needs the same keyboard dispatch. */}
      <ThemeProvider>
        {/* Above both routes: a share link's page needs the instance's name,
            language and external services as much as the signed-in pages. */}
        <ConfigProvider>
          <AppShellEffects />
          <ShortcutProvider>
            {/* Last-resort boundary: without it any uncaught throw (including a
                lazy chunk that 404s after a deploy) blanks the whole page. */}
            <ErrorBoundary label="app-root">
              <Suspense fallback={<div className="ui-loading-note">Loading...</div>}>
                {isPublicRoute ? <SharedView /> : <PrivateAppShell />}
              </Suspense>
            </ErrorBoundary>
            <ShortcutHelp />
          </ShortcutProvider>
        </ConfigProvider>
      </ThemeProvider>
    </>
  );
}

export default App;
