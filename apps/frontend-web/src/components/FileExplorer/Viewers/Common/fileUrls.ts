// Shared URL builders for viewer components.
//
// A file's routes are the same for its owner and for a share's visitor; only
// where they start differs (`share`, the share token, on `apiUrl`). The
// backend answers both with the same handlers (api/file_access.rs, AR-24).
//
// Viewers must never hardcode `/api/fs/...`: a share-link visitor is
// unauthenticated and would get a 401. Always build URLs here (or through the
// `useFileUrls()` hook in ShareContext, which binds the current share token).

import { apiUrl, routes } from '../../../../lib/api';

export const buildContentUrl = (fileUuid?: string, shareToken?: string) =>
    apiUrl(routes.file, { uuid: fileUuid ?? '' }, { share: shareToken });

/**
 * A reference found inside `baseFileUuid` (a texture in a model, an image in a
 * markdown file), resolved against the directory holding that file.
 *
 * `relativePath` is what the document says, normalized by
 * `normalizeAssetReference` - never a URL. One request, no listing: the old
 * route (list the parent, index by name, rewrite to `files/:uuid`) could not
 * reach a subfolder on a share link at all, because a directory has no uuid
 * (viewer-external-asset-api-2026-09-21.md).
 */
export const buildRelativeAssetUrl = (
    baseFileUuid: string | undefined,
    relativePath: string,
    shareToken?: string
) => apiUrl(routes.fileRelative, { uuid: baseFileUuid ?? '' }, { share: shareToken, query: { path: relativePath } });

/**
 * The content URL with the filename as its last segment, for consumers that
 * read the extension off the URL (EmulatorJS names its save files after it).
 */
export const buildNamedContentUrl = (fileUuid: string, filename: string, shareToken?: string) =>
    apiUrl(routes.fileNamed, { uuid: fileUuid, filename }, { share: shareToken });

export const buildThumbnailUrl = (fileUuid?: string, shareToken?: string) =>
    apiUrl(routes.fileThumbnail, { uuid: fileUuid ?? '' }, { share: shareToken });

/** A video's storyboard layout (404 until the worker has made it). */
export const buildStoryboardUrl = (fileUuid: string, shareToken?: string) =>
    apiUrl(routes.fileStoryboard, { uuid: fileUuid }, { share: shareToken });

/** The storyboard's picture, keyed by the content it was made from. */
export const buildStoryboardImageUrl = (fileUuid: string, contentVersion: number, shareToken?: string) =>
    apiUrl(routes.fileStoryboardImage, { uuid: fileUuid }, { share: shareToken, query: { v: contentVersion } });

/**
 * Sibling listing for viewers that resolve external references (textures,
 * includes, symbol libraries).
 *
 * A share's folders are named by the folder's uuid (its `children` route); the
 * owner's by the parent inode. Returns null when the caller has neither.
 */
export const buildChildrenUrl = (
    parentIno?: number,
    shareToken?: string,
    shareParentUuid?: string
): string | null => {
    if (shareToken) {
        if (!shareParentUuid) return null;
        return apiUrl(routes.shareChildren, { token: shareToken }, { query: { uuid: shareParentUuid } });
    }
    if (parentIno === undefined || parentIno === null) return null;
    return apiUrl(routes.children, { ino: parentIno });
};

/** Timestamped transcript chunks (RDB-backed; not the Qdrant text). */
export const buildTranscriptUrl = (fileUuid: string, shareToken?: string) =>
    apiUrl(routes.fileTranscript, { uuid: fileUuid }, { share: shareToken });

export const buildSqliteTablesUrl = (fileUuid?: string, shareToken?: string) =>
    apiUrl(routes.fileSqliteTables, { uuid: fileUuid ?? '' }, { share: shareToken });

export const buildSqliteTableContentUrl = (fileUuid: string | undefined, table: string, shareToken?: string) =>
    apiUrl(routes.fileSqliteTable, { uuid: fileUuid ?? '', table }, { share: shareToken });

export const buildArchiveListUrl = (fileUuid?: string, shareToken?: string) =>
    apiUrl(routes.fileArchiveContents, { uuid: fileUuid ?? '' }, { share: shareToken });

export const buildArchiveExtractUrl = (fileUuid: string | undefined, entryPath: string, shareToken?: string) =>
    apiUrl(routes.fileArchiveExtract, { uuid: fileUuid ?? '' }, { share: shareToken, query: { path: entryPath } });
