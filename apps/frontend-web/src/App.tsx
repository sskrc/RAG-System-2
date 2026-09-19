import { lazy, Suspense, useEffect } from 'react';
import { ShortcutHelp, ShortcutProvider } from './shortcuts';
import ErrorBoundary from './components/common/ErrorBoundary';
import { ThemeProvider } from './theme';
import { ExternalServicesProvider } from './config';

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
        {/* Above both routes: share-link visitors run the same viewers, and
            those viewers need to know whether they may call out. */}
        <ExternalServicesProvider>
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
        </ExternalServicesProvider>
      </ThemeProvider>
    </>
  );
}

export default App;
