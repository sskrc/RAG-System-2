import React from 'react';
import { ShareContext, type ShareContextValue } from './ShareContext';

/** Provides the share token once, above every viewer. See `ShareContext.ts`. */
export const ShareProvider: React.FC<ShareContextValue & { children: React.ReactNode }> = ({
    shareToken,
    shareParentUuid,
    detached,
    children,
}) => {
    const detachedKey = detached?.key;
    const detachedUrl = detached?.url;
    const value = React.useMemo(
        () => ({
            shareToken,
            shareParentUuid,
            detached: detachedKey !== undefined && detachedUrl !== undefined ? { key: detachedKey, url: detachedUrl } : undefined,
        }),
        [shareToken, shareParentUuid, detachedKey, detachedUrl]
    );
    return <ShareContext.Provider value={value}>{children}</ShareContext.Provider>;
};
