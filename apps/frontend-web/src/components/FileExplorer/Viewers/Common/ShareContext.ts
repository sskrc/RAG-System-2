import React from 'react';
import {
    buildAnkiCardsUrl,
    buildArchiveExtractUrl,
    buildArchiveListUrl,
    buildMailArchiveUrl,
    buildContentUrl,
    buildRelativeAssetUrl,
    buildSqliteTableContentUrl,
    buildSqliteTablesUrl,
    buildStoryboardImageUrl,
    buildStoryboardUrl,
    buildThumbnailUrl,
} from './fileUrls';
import { createAssetResolver } from './siblings';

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
    /**
     * A file that is not the explorer's (a file of a conversation): only its
     * bytes, read at `url`. The preview names it by `key` (never a uuid of the
     * explorer's), and `contentUrl(key)` is that URL
     * (chat-attachment-viewer-2026-11-24.md).
     */
    detached?: DetachedSource;
}

/** Where the bytes of a file outside the explorer are read (`ShareContextValue.detached`). */
export interface DetachedSource {
    key: string;
    url: string;
}

export const ShareContext = React.createContext<ShareContextValue>({});

type ShareOverrides = Pick<ShareContextValue, 'shareToken' | 'shareParentUuid'>;

const useShareContext = (overrides?: ShareOverrides): ShareContextValue => {
    const ctx = React.useContext(ShareContext);
    return {
        shareToken: overrides?.shareToken ?? ctx.shareToken,
        shareParentUuid: overrides?.shareParentUuid ?? ctx.shareParentUuid,
        detached: ctx.detached,
    };
};

/**
 * URL builders bound to the active share token. Prefer this over importing the
 * raw builders so a viewer can never forget the token.
 */
export const useFileUrls = (overrides?: ShareOverrides) => {
    const { shareToken, shareParentUuid, detached } = useShareContext(overrides);
    return React.useMemo(() => ({
        shareToken,
        shareParentUuid,
        isShareMode: Boolean(shareToken),
        /** The file's bytes: the only URL a viewer builds for them (a file outside the explorer has no other). */
        contentUrl: (fileUuid?: string) => (detached && fileUuid === detached.key ? detached.url : buildContentUrl(fileUuid, shareToken)),
        /** `fileUuid` is a file outside the explorer (`detached`): its URL is its owner's, with that route's headers. */
        isDetached: (fileUuid?: string) => Boolean(detached && fileUuid === detached.key),
        thumbnailUrl: (fileUuid?: string) => buildThumbnailUrl(fileUuid, shareToken),
        storyboardUrl: (fileUuid: string) => buildStoryboardUrl(fileUuid, shareToken),
        storyboardImageUrl: (fileUuid: string, contentVersion: number) =>
            buildStoryboardImageUrl(fileUuid, contentVersion, shareToken),
        /**
         * How a viewer turns the references inside `baseFileUuid` (its textures,
         * libraries, includes) into URLs: against its directory, the file's own
         * URL passed as it is, and nothing for a file of a conversation, which has
         * no directory (`createAssetResolver`). The one way a viewer gets one.
         */
        assetResolver: (baseFileUuid: string | undefined, remapReference?: (relativePath: string) => string | null) =>
            createAssetResolver({
                baseFileUuid,
                shareToken,
                remapReference,
                ownUrl: detached && baseFileUuid === detached.key ? detached.url : buildContentUrl(baseFileUuid, shareToken),
                detached: Boolean(detached && baseFileUuid === detached.key),
            }),
        /** A reference inside `baseFileUuid`, resolved against its directory. */
        relativeAssetUrl: (baseFileUuid: string | undefined, relativePath: string) =>
            buildRelativeAssetUrl(baseFileUuid, relativePath, shareToken),
        sqliteTablesUrl: (fileUuid?: string) => buildSqliteTablesUrl(fileUuid, shareToken),
        sqliteTableContentUrl: (fileUuid: string | undefined, table: string) =>
            buildSqliteTableContentUrl(fileUuid, table, shareToken),
        archiveExtractUrl: (fileUuid: string | undefined, entryPath: string) =>
            buildArchiveExtractUrl(fileUuid, entryPath, shareToken),
        ankiCardsUrl: (fileUuid?: string) => buildAnkiCardsUrl(fileUuid, shareToken),
        archiveListUrl: (fileUuid?: string) => buildArchiveListUrl(fileUuid, shareToken),
        mailArchiveUrl: (fileUuid?: string) => buildMailArchiveUrl(fileUuid, shareToken),
    }), [shareToken, shareParentUuid, detached]);
};

/**
 * The bytes of `fileUuid`, as a viewer reads them: `useFileUrls().contentUrl`
 * as a value, for a viewer that reads one file.
 */
export const useContentUrl = (fileUuid: string | undefined, overrides?: ShareOverrides): string =>
    useFileUrls(overrides).contentUrl(fileUuid);

export default ShareContext;
