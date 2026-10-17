import React from 'react';
import { ShareContext, type ShareContextValue } from './ShareContext';

/** Provides the share token once, above every viewer. See `ShareContext.ts`. */
export const ShareProvider: React.FC<ShareContextValue & { children: React.ReactNode }> = ({
    shareToken,
    shareParentUuid,
    children,
}) => {
    const value = React.useMemo(
        () => ({ shareToken, shareParentUuid }),
        [shareToken, shareParentUuid]
    );
    return <ShareContext.Provider value={value}>{children}</ShareContext.Provider>;
};
