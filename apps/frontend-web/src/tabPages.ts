import type { TabId } from './router';
import { lazyPart, type Readable } from './utils/lazyPart';

/**
 * The page of each tab, its code read when it is asked for. In a table of its own so that the entry can ask for
 * the tab the address names beside the shell, not after it
 * (performance-2026-12-26.md); the shell draws from the same table.
 */
export const tabPages = {
    explorer: lazyPart(() => import('./components/FileExplorer/FileExplorer')),
    photos: lazyPart(() => import('./components/Photos/PhotoExplorer')),
    chat: lazyPart(() => import('./components/RagSystemChat/RagSystemChat')),
    dashboard: lazyPart(() => import('./components/Dashboard/Dashboard')),
    logs: lazyPart(() => import('./components/LogViewer/LogViewer')),
    settings: lazyPart(() => import('./components/Settings/Settings')),
} satisfies Record<TabId, Readable>;
