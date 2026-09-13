import React from 'react';
import { ShareContext, type ShareContextValue } from './ShareContext';

/** Provides the share token once, above every viewer. See `ShareContext.ts`. */
export const ShareProvider: React.FC<ShareContextValue & { children: React.ReactNode }> = ({
    shareToken,
    shareSubPath,
    shareParentUuid,
    children,
}) => {
    const value = React.useMemo(
        () => ({ shareToken, shareSubPath, shareParentUuid }),
        [shareToken, shareSubPath, shareParentUuid]
    );
    return <ShareContext.Provider value={value}>{children}</ShareContext.Provider>;
};
