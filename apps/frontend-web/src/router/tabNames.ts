/**
 * The tabs' names, without what the shell draws them with: the entry reads
 * the tab of the address before the shell (and its icons) is there.
 */
const TAB_IDS = ['explorer', 'photos', 'chat', 'dashboard', 'logs', 'settings'] as const;

export type TabId = (typeof TAB_IDS)[number];

/** The page a path names; anything else (`/` among them) is the explorer. */
export const tabFromPath = (pathname: string): TabId => {
    const segment = pathname.split('/')[1]?.toLowerCase() ?? '';
    return TAB_IDS.find((id) => id === segment) ?? 'explorer';
};
