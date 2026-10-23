import React from 'react';
import {
    buildArchiveExtractUrl,
    buildContentUrl,
    buildRelativeAssetUrl,
    buildSqliteTableContentUrl,
    buildSqliteTablesUrl,
    buildStoryboardImageUrl,
    buildStoryboardUrl,
    buildThumbnailUrl,
} from './fileUrls';

/**
 * Share context for viewers.
 *
 * A share-link visitor is unauthenticated, so `/api/fs/...` returns 401 for
 * them. Rather than threading `shareToken` through every registry row (which is
 * how 13 viewers silently ended up broken), the overlay provides the token
 * once (see `ShareProvider`) and viewers pull pre-bound URL builders out of
 * `useFileUrls()`.
 *
 * Viewers that already accept `shareToken`/`shareParentUuid` as props keep
 * working: pass the prop into `useFileUrls(props)` and it wins over the
 * context value.
 *
 * The provider lives in its own file so this one exports only the context and
 * hooks (react-refresh/only-export-components).
 */
export interface ShareContextValue {
    shareToken?: string;
    shareParentUuid?: string;
}

export const ShareContext = React.createContext<ShareContextValue>({});

export const useShareContext = (overrides?: ShareContextValue): ShareContextValue => {
    const ctx = React.useContext(ShareContext);
    return {
        shareToken: overrides?.shareToken ?? ctx.shareToken,
        shareParentUuid: overrides?.shareParentUuid ?? ctx.shareParentUuid,
    };
};

/**
 * URL builders bound to the active share token. Prefer this over importing the
 * raw builders so a viewer can never forget the token.
 */
export const useFileUrls = (overrides?: ShareContextValue) => {
    const { shareToken, shareParentUuid } = useShareContext(overrides);
    return React.useMemo(() => ({
        shareToken,
        shareParentUuid,
        isShareMode: Boolean(shareToken),
        contentUrl: (fileUuid?: string) => buildContentUrl(fileUuid, shareToken),
        thumbnailUrl: (fileUuid?: string) => buildThumbnailUrl(fileUuid, shareToken),
        storyboardUrl: (fileUuid: string) => buildStoryboardUrl(fileUuid, shareToken),
        storyboardImageUrl: (fileUuid: string, contentVersion: number) =>
            buildStoryboardImageUrl(fileUuid, contentVersion, shareToken),
        /** A reference inside `baseFileUuid`, resolved against its directory. */
        relativeAssetUrl: (baseFileUuid: string | undefined, relativePath: string) =>
            buildRelativeAssetUrl(baseFileUuid, relativePath, shareToken),
        sqliteTablesUrl: (fileUuid?: string) => buildSqliteTablesUrl(fileUuid, shareToken),
        sqliteTableContentUrl: (fileUuid: string | undefined, table: string) =>
            buildSqliteTableContentUrl(fileUuid, table, shareToken),
        archiveExtractUrl: (fileUuid: string | undefined, entryPath: string) =>
            buildArchiveExtractUrl(fileUuid, entryPath, shareToken),
    }), [shareToken, shareParentUuid]);
};

export default ShareContext;
