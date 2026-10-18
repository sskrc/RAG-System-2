import { useSyncExternalStore } from 'react';

const KEY = 'rag_system_show_hidden';
const subscribers = new Set<() => void>();

const read = (): boolean => {
    try {
        return localStorage.getItem(KEY) === 'true';
    } catch {
        return false;
    }
};

let current = read();

const subscribe = (notify: () => void) => {
    subscribers.add(notify);
    return () => {
        subscribers.delete(notify);
    };
};

const setShowHidden = (show: boolean) => {
    current = show;
    try {
        localStorage.setItem(KEY, String(show));
    } catch {
        // Kept for this page all the same.
    }
    subscribers.forEach((notify) => notify());
};

/**
 * Whether the file lists show dot files, a per-browser preference
 * (architecture-review-ui-shell-2026-10-18.md). It lived in the signed-in
 * user's context, so flipping it re-rendered everything that reads the user.
 */
export const useShowHidden = (): [boolean, (show: boolean) => void] =>
    [useSyncExternalStore(subscribe, () => current), setShowHidden];
