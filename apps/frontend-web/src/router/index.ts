export {
    currentQuery,
    currentUrl,
    goBack,
    goForward,
    historyMark,
    markId,
    markRecord,
    navigate,
    onHistoryPop,
    pushEntry,
    replaceEntry,
    setQuery,
    useHistoryPop,
    useLocationValue,
    type HistoryMark,
    type StatePatch,
} from './history';
export {
    TABS,
    isTabAvailable,
    openTab,
    tabPath,
    useActiveTab,
    type TabAccess,
    type TabRoute,
} from './tabs';
export { tabFromPath, type TabId } from './tabNames';
