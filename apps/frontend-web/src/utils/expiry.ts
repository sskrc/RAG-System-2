import type { TFunction } from 'i18next';

/**
 * When a share link or a published page stops working, with the time: a link
 * made for 24 hours showed only the day, and one that no longer worked looked
 * like any other (feature-gaps-2026-12-28.md 21). `unixSeconds` is the
 * server's `expires_at`; null and 0 are "never", as they are there.
 */
export const formatExpiry = (unixSeconds: number | null | undefined, t: TFunction, now: number = Date.now()): string => {
    if (!unixSeconds) return t('sidebar.noExpiry');
    const date = new Date(unixSeconds * 1000).toLocaleString([], {
        year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
    });
    return now > unixSeconds * 1000 ? t('sidebar.expired', { date }) : date;
};
