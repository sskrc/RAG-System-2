import React from 'react';
import {
    buildArchiveExtractUrl,
    buildArchiveListUrl,
    buildChildrenUrl,
    buildContentUrl,
    buildMetadataUrl,
    buildRelativeAssetUrl,
    buildRichMetadataUrl,
    buildSqliteTableContentUrl,
    buildSqliteTablesUrl,
    buildThumbnailUrl,
} from './fileUrls';

/**
 * Share context for viewers.
 *
 * A share-link visitor is unauthenticated, so `/api/fs/...` returns 401 for
 * them. Rather than threading `shareToken` through every propsMapper (which is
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
    shareSubPath?: string;
    shareParentUuid?: string;
}

export const ShareContext = React.createContext<ShareContextValue>({});

export const useShareContext = (overrides?: ShareContextValue): ShareContextValue => {
    const ctx = React.useContext(ShareContext);
    return {
        shareToken: overrides?.shareToken ?? ctx.shareToken,
        shareSubPath: overrides?.shareSubPath ?? ctx.shareSubPath,
        shareParentUuid: overrides?.shareParentUuid ?? ctx.shareParentUuid,
    };
};

export const useIsShareMode = () => Boolean(useShareContext().shareToken);

/**
 * URL builders bound to the active share token. Prefer this over importing the
 * raw builders so a viewer can never forget the token.
 */
export const useFileUrls = (overrides?: ShareContextValue) => {
    const { shareToken, shareSubPath, shareParentUuid } = useShareContext(overrides);
    return React.useMemo(() => ({
        shareToken,
        shareSubPath,
        shareParentUuid,
        isShareMode: Boolean(shareToken),
        contentUrl: (fileUuid?: string) => buildContentUrl(fileUuid, shareToken),
        thumbnailUrl: (fileUuid?: string) => buildThumbnailUrl(fileUuid, shareToken),
        metadataUrl: (fileUuid?: string) => buildMetadataUrl(fileUuid, shareToken),
        richMetadataUrl: (fileUuid?: string) => buildRichMetadataUrl(fileUuid, shareToken),
        /** A reference inside `baseFileUuid`, resolved against its directory. */
        relativeAssetUrl: (baseFileUuid: string | undefined, relativePath: string) =>
            buildRelativeAssetUrl(baseFileUuid, relativePath, shareToken),
        childrenUrl: (parentIno?: number, parentUuid?: string) =>
            buildChildrenUrl(parentIno, shareToken, parentUuid ?? shareParentUuid),
        sqliteTablesUrl: (fileUuid?: string) => buildSqliteTablesUrl(fileUuid, shareToken),
        sqliteTableContentUrl: (fileUuid: string | undefined, table: string) =>
            buildSqliteTableContentUrl(fileUuid, table, shareToken),
        archiveListUrl: (fileUuid?: string) => buildArchiveListUrl(fileUuid, shareToken),
        archiveExtractUrl: (fileUuid: string | undefined, entryPath: string) =>
            buildArchiveExtractUrl(fileUuid, entryPath, shareToken),
    }), [shareToken, shareSubPath, shareParentUuid]);
};

export default ShareContext;
