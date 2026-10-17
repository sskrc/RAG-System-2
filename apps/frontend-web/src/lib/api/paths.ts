/**
 * Every URL the frontend calls, built here.
 *
 * The `/api/...` prefixes used to be spelled out at 180 call sites in 44
 * files. That is what made the share-link bug structural: a viewer could
 * write `/api/fs/...` and no one noticed until an unauthenticated visitor got
 * a 401. `Viewers/Common/fileUrls.ts` fixed it for the viewers; this fixes it
 * for everything else, and an ESLint rule keeps new literals out.
 *
 * Pure string building — no network, no React — so the routing is testable on
 * its own.
 */

/** Authenticated app API: the backend serves it under this path itself. */
const FS_ROOT = '/api/fs';
/** Unauthenticated endpoints: share links, published pages, shell config. */
const PUBLIC_ROOT = '/api/v1/public';
/** First-run wizard, served only before the instance is configured. */
const SETUP_ROOT = '/api/setup';

const join = (root: string, suffix: string) =>
    suffix ? `${root}/${suffix.replace(/^\/+/, '')}` : root;

const query = (params: Record<string, string | number | boolean | undefined | null>) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null || value === '') continue;
        search.set(key, String(value));
    }
    const encoded = search.toString();
    return encoded ? `?${encoded}` : '';
};

/**
 * Escape hatch for the long tail of one-off endpoints.
 *
 * Prefer a named builder below when the endpoint has more than one caller —
 * the point of this module is that changing a route means changing one line.
 */
export const fsPath = (suffix = '') => join(FS_ROOT, suffix);
export const publicPath = (suffix = '') => join(PUBLIC_ROOT, suffix);
export const setupPath = (suffix = '') => join(SETUP_ROOT, suffix);
/**
 * Where a published page is served: the link a visitor opens, not an API
 * call. The slug is encoded here and in `api.page`: links and the DELETE path
 * used to splice it in raw, so a slug with `#` or `?` opened nothing and
 * unpublished a different page (PA-259). New slugs are limited to
 * `[A-Za-z0-9._-]`; the encoding covers the ones made before that.
 */
export const publishedPagePath = (slug: string) => `/pages/${encodeURIComponent(slug)}`;
export const publishedPageUrl = (slug: string, origin = window.location.origin) =>
    `${origin}${publishedPagePath(slug)}`;

/**
 * Where a file's own routes start (`files/:uuid/...`): the owner's `/api/fs`,
 * or a share's root for its visitor. The backend answers both with the same
 * handlers (api/file_access.rs), so one URL is built either way, and the
 * share is told here alone (AR-24).
 */
export const fileRoot = (shareToken?: string) =>
    shareToken ? join(PUBLIC_ROOT, `shares/${encodeURIComponent(shareToken)}`) : FS_ROOT;

/**
 * Where the photo routes start: the owner's library, or a share's gallery,
 * whose read routes take the same shapes (`photos/assets/...`,
 * `photos/faces/:id/thumbnail`).
 */
export const photosRoot = (shareToken?: string) =>
    shareToken ? join(PUBLIC_ROOT, `shares/${encodeURIComponent(shareToken)}/photos`) : join(FS_ROOT, 'photos');

/**
 * A download, for the owner or through the share `shareToken` (api/download.rs):
 * `GET` one item by `?uuid=` (a file as an attachment, a folder as a ZIP;
 * through a share, the share itself without one), `POST { uuids }` a
 * selection as one ZIP.
 */
export const downloadPath = (shareToken?: string, uuid?: string) =>
    join(fileRoot(shareToken), 'download') + query({ uuid });

/** A file's route: its bytes (`sub` empty) or one of its sub-routes. */
export const filePath = (uuid: string, sub = '', shareToken?: string) =>
    join(fileRoot(shareToken), `files/${encodeURIComponent(uuid)}${sub ? `/${sub}` : ''}`);

/** Slugs the server accepts for a new page (api/pages.rs). */
export const isValidPageSlug = (slug: string) =>
    /^[A-Za-z0-9._-]{1,128}$/.test(slug) && slug !== '.' && slug !== '..';

export const api = {
    fs: fsPath,
    public: publicPath,
    setup: setupPath,
    /**
     * A prefix other paths are appended to (`photos`, a share's root), not a
     * route of its own. Said apart from `fs` / `public` so the route contract
     * test (apiRoutes.contract.test.ts) holds every other call to a whole
     * route: a wrong path could otherwise pass as somebody's prefix.
     */
    fsBase: fsPath,
    publicBase: publicPath,
    query,

    /**
     * A reference written inside a file (`tex/body.png` in a model, `images/a.png`
     * in a markdown document), resolved against the directory holding `uuid`.
     * One request per reference, and no directory listing: see
     * `Viewers/Common/siblings.ts`.
     */
    fileRelative: (uuid: string, relativePath: string, shareToken?: string) =>
        filePath(uuid, 'relative', shareToken) + query({ path: relativePath }),
    /** A file's route, for its owner or through the share `shareToken`. */
    file: filePath,
    /** A download, for the owner or through the share `shareToken`. */
    download: downloadPath,
    /** Where the photo routes start, for the owner or a share's gallery. */
    photosRoot,

    /** The chat's conversations, kept server-side since 2026-09-23. */
    chatSessions: (params?: { limit?: number; offset?: number }) =>
        fsPath('ai/chat/sessions') + query(params ?? {}),
    chatSession: (id: string) => fsPath(`ai/chat/sessions/${encodeURIComponent(id)}`),
    chatSessionTruncate: (id: string) =>
        fsPath(`ai/chat/sessions/${encodeURIComponent(id)}/truncate`),
    /** Join a turn that is still running, from its first event. 204 when none is. */
    chatSessionStream: (id: string) =>
        fsPath(`ai/chat/sessions/${encodeURIComponent(id)}/stream`),
    /** The caller's conversations that mention every word of `q`. */
    chatSearch: (q: string, limit?: number) => fsPath('ai/chat/search') + query({ q, limit }),
    chatAttachment: (id: string) => fsPath(`ai/chat/attachments/${encodeURIComponent(id)}`),
    /** Audio / video for the next message, streamed ahead of it. */
    chatUploads: () => fsPath('ai/chat/uploads'),
    chatUpload: (id: string) => fsPath(`ai/chat/uploads/${encodeURIComponent(id)}`),

    /** A published page by slug: DELETE unpublishes it. */
    page: (slug: string) => fsPath(`pages/${encodeURIComponent(slug)}`),

    // Not under /api/fs: these are handled by the auth layer and the OAuth
    // callback respectively, before the app API sees them.
    authLogin: () => '/api/auth/login',
    authLogout: () => '/api/auth/logout',
    googleDriveOAuthStart: () => '/api/google-drive/oauth/start',
    /** OIDC callback the provider redirects back to; absolute, not fetched. */
    authCallback: () => '/api/auth/callback',
    /** WOPI host endpoint Collabora calls back on; absolute, not fetched. */
    wopiFiles: (identifier: string) => `/api/wopi/files/${encodeURIComponent(identifier)}`,
    googleDriveOAuthCallback: () => '/api/google-drive/oauth/callback',
} as const;
