// Shared URL builders for viewer components.
// Normal mode uses /api/fs, share mode goes through the public share endpoints.
//
// Viewers must never hardcode `/api/fs/...`: a share-link visitor is
// unauthenticated and would get a 401. Always build URLs here (or through the
// `useFileUrls()` hook in ShareContext, which binds the current share token).

import { api } from '../../../../lib/api';

const publicShareUrl = (shareToken: string, suffix: string, fileUuid?: string, extraQuery?: string) => {
    let url = api.public(`shares/${shareToken}/${suffix}`);
    const uuid = fileUuid?.trim();
    const params: string[] = [];
    if (uuid) params.push(`uuid=${encodeURIComponent(uuid)}`);
    if (extraQuery) params.push(extraQuery);
    if (params.length) url += `?${params.join('&')}`;
    return url;
};

export const buildContentUrl = (fileUuid?: string, shareToken?: string) => {
    if (shareToken) return publicShareUrl(shareToken, 'content', fileUuid);
    return api.fs(`files/${fileUuid}`);
};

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
) => {
    if (shareToken) {
        return publicShareUrl(
            shareToken,
            'content',
            baseFileUuid,
            `path=${encodeURIComponent(relativePath)}`
        );
    }
    return api.fileRelative(baseFileUuid ?? '', relativePath);
};

/**
 * The content URL with the filename as its last segment, for consumers that
 * read the extension off the URL (EmulatorJS names its save files after it).
 * A share link has no such route, so it gets the plain content URL.
 */
export const buildNamedContentUrl = (fileUuid: string, filename: string, shareToken?: string) => {
    if (shareToken) return buildContentUrl(fileUuid, shareToken);
    return api.fs(`files/${fileUuid}/${encodeURIComponent(filename)}`);
};

export const buildThumbnailUrl = (fileUuid?: string, shareToken?: string) => {
    if (shareToken) return publicShareUrl(shareToken, 'thumbnail', fileUuid);
    return api.fs(`files/${fileUuid}/thumbnail`);
};

/** Basic inode metadata (equivalent of /api/fs/metadata/uuid/:uuid). */
export const buildMetadataUrl = (fileUuid?: string, shareToken?: string) => {
    if (shareToken) return publicShareUrl(shareToken, 'metadata', fileUuid);
    return api.fs(`metadata/uuid/${fileUuid}`);
};

export const buildRichMetadataUrl = (fileUuid?: string, shareToken?: string) => {
    if (shareToken) return publicShareUrl(shareToken, 'metadata/rich', fileUuid);
    return api.fs(`metadata/uuid/${fileUuid}/rich`);
};

/**
 * Sibling listing for viewers that resolve external references (textures,
 * includes, symbol libraries).
 *
 * In share mode the content endpoint returns a directory listing when the
 * target uuid is a directory, so the parent uuid — not the parent inode — is
 * what identifies the folder. Returns null when the caller has neither.
 */
export const buildChildrenUrl = (
    parentIno?: number,
    shareToken?: string,
    shareParentUuid?: string
): string | null => {
    if (shareToken) {
        if (!shareParentUuid) return null;
        return publicShareUrl(shareToken, 'content', shareParentUuid);
    }
    if (parentIno === undefined || parentIno === null) return null;
    return api.fs(`metadata/${parentIno}/children`);
};

/** Timestamped transcript chunks (RDB-backed; not the Qdrant text). */
export const buildTranscriptUrl = (fileUuid: string, shareToken?: string) => {
    const encodedUuid = encodeURIComponent(fileUuid);
    if (shareToken) {
        return api.public(`shares/${encodeURIComponent(shareToken)}/ai/transcript?uuid=${encodedUuid}`);
    }
    return api.fs(`ai/transcript/${encodedUuid}`);
};

export const buildSqliteTablesUrl = (fileUuid?: string, shareToken?: string) => {
    if (shareToken) return publicShareUrl(shareToken, 'sqlite/tables', fileUuid);
    return api.fs(`files/${fileUuid}/sqlite/tables`);
};

export const buildSqliteTableContentUrl = (fileUuid: string | undefined, table: string, shareToken?: string) => {
    const encoded = encodeURIComponent(table);
    if (shareToken) return publicShareUrl(shareToken, `sqlite/tables/${encoded}/content`, fileUuid);
    return api.fs(`files/${fileUuid}/sqlite/tables/${encoded}/content`);
};

export const buildArchiveListUrl = (fileUuid?: string, shareToken?: string) => {
    if (shareToken) return publicShareUrl(shareToken, 'archive/contents', fileUuid);
    return api.fs(`files/${fileUuid}/archive/contents`);
};

export const buildArchiveExtractUrl = (fileUuid: string | undefined, entryPath: string, shareToken?: string) => {
    if (shareToken) {
        return publicShareUrl(shareToken, 'archive/extract', fileUuid, `path=${encodeURIComponent(entryPath)}`);
    }
    return api.fs(`files/${fileUuid}/archive/extract?path=${encodeURIComponent(entryPath)}`);
};
