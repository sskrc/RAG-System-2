import { FolderTree, Images, LayoutDashboard, MessageSquare, Palette, ScrollText, Settings, type LucideIcon } from 'lucide-react';
import { navigate, useLocationValue } from './history';

/**
 * The app's pages (tabs), in one table: the path, the sidebar's entry and who
 * may open it (architecture-review-router-2026-10-18.md). The shell drew the
 * pages from a list of keys and a switch, and the sidebar kept its own menu
 * with its own conditions, which did not agree: the sidebar showed the chat
 * while the settings were still loading, and a page someone could not open
 * kept its URL for some pages and was put back to the explorer for others.
 */

export type TabId = 'explorer' | 'photos' | 'chat' | 'design' | 'dashboard' | 'logs' | 'settings';

/** What decides which pages someone can open. */
export interface TabAccess {
    isAdmin: boolean;
    photosEnabled: boolean;
    aiEnabled: boolean;
}

export interface TabRoute {
    id: TabId;
    /** Where the sidebar lists it. */
    group: 'top' | 'bottom';
    icon: LucideIcon;
    labelKey: string;
    available: (access: TabAccess) => boolean;
}

export const TABS: readonly TabRoute[] = [
    { id: 'explorer', group: 'top', icon: FolderTree, labelKey: 'sidebar.menu.explorer', available: () => true },
    { id: 'photos', group: 'top', icon: Images, labelKey: 'sidebar.menu.photos', available: (access) => access.photosEnabled },
    { id: 'chat', group: 'top', icon: MessageSquare, labelKey: 'sidebar.menu.chat', available: (access) => access.aiEnabled },
    // A design made with the chat on a canvas (design-workspace-2026-11-23.md D4).
    { id: 'design', group: 'top', icon: Palette, labelKey: 'sidebar.menu.design', available: (access) => access.aiEnabled },
    { id: 'dashboard', group: 'bottom', icon: LayoutDashboard, labelKey: 'sidebar.menu.dashboard', available: (access) => access.isAdmin },
    { id: 'logs', group: 'bottom', icon: ScrollText, labelKey: 'sidebar.menu.logs', available: (access) => access.isAdmin },
    { id: 'settings', group: 'bottom', icon: Settings, labelKey: 'sidebar.menu.settings', available: () => true },
];

/** Where a page opens, and the start of every link into it. */
export const tabPath = (id: TabId) => `/${id}`;

/** The page a path names; anything else (`/` among them) is the explorer. */
export const tabFromPath = (pathname: string): TabId => {
    const segment = pathname.split('/')[1]?.toLowerCase() ?? '';
    return TABS.find((tab) => tab.id === segment)?.id ?? 'explorer';
};

export const isTabAvailable = (id: TabId, access: TabAccess) => (
    TABS.find((tab) => tab.id === id)?.available(access) ?? false
);

/** The page the URL is on. */
export const useActiveTab = (): TabId => useLocationValue((url) => tabFromPath(url.pathname));

/**
 * A page from the sidebar: its start, as a new entry. Clicking the page
 * already open keeps where it is (its query), the way it always has.
 */
export const openTab = (id: TabId) => {
    if (tabFromPath(window.location.pathname) === id) return;
    navigate(tabPath(id));
};
