/**
 * Every backend route the frontend calls, in one table: where it is mounted,
 * its path as the Rust router writes it, and the methods called on it
 * (architecture-review-api-routes-2026-10-18.md). A URL is built from a row,
 * `apiUrl(routes.fileThumbnail, { uuid }, { share })`, and nowhere else: the
 * builders that took a free path (`api.fs('…')`) are gone, so a route the
 * table does not have cannot be called, and `apiRoutes.contract.test.ts`
 * holds every row to a `.route(…)` of the backend with the same path and the
 * methods.
 *
 * Before, 26 named builders covered 28 calls and 157 calls in 45 files spelled
 * the rest of the path out (`files/{uuid}` in 9 files, the photo routes as
 * `${apiBasePath}/…` in 20), so renaming a route meant searching strings.
 */

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Where a route is mounted:
 *  - `fs`: the signed-in user's API (`/api/fs`)
 *  - `shared`: a file's, the gallery's and the download routes, and the
 *    score drawing, which the owner reads under `/api/fs` and a share's
 *    visitor under the share's root (`/api/v1/public/shares/:token`,
 *    api/file_access.rs): pass `share`
 *  - `public`: no session (`/api/v1/public`)
 *  - `setup`: the first-run wizard (`/api/setup`)
 *  - `root`: a path of its own under `/api` (sign-in, OAuth, WOPI)
 */
export type Mount = 'fs' | 'shared' | 'public' | 'setup' | 'root';

export interface Route<P extends string = string, M extends Mount = Mount> {
    readonly mount: M;
    /** The path below the mount; `:name` segments are parameters. */
    readonly path: P;
    readonly methods: readonly Method[];
}

const route = <M extends Mount, P extends string>(mount: M, path: P, ...methods: Method[]): Route<P, M> => ({ mount, path, methods });
const fs = <P extends string>(path: P, ...methods: Method[]) => route('fs', path, ...methods);
const shared = <P extends string>(path: P, ...methods: Method[]) => route('shared', path, ...methods);
const pub = <P extends string>(path: P, ...methods: Method[]) => route('public', path, ...methods);

export const routes = {
    // ── Folders and files (the owner) ───────────────────────────────────────
    userInfo: fs('user/info', 'GET'),
    metadata: fs('metadata/:ino', 'GET'),
    metadataByUuid: fs('metadata/uuid/:uuid', 'GET'),
    children: fs('metadata/:ino/children', 'GET'),
    childrenEvents: fs('metadata/:ino/children/events', 'GET'),
    fsEvents: fs('fs/events', 'GET'),
    /** What changed of the caller's own (their conversations), for their other screens (chat-live-sync-2026-12-15.md). */
    userEvents: fs('user/events', 'GET'),
    directories: fs('fs/directories', 'POST'),
    /** A file or folder by inode: DELETE moves it to the bin. */
    inode: fs('fs/files/:ino', 'DELETE'),
    upload: fs('fs/upload', 'POST'),
    uploadInit: fs('fs/upload/init', 'POST'),
    uploadChunk: fs('fs/upload/chunk/:upload_id', 'POST'),
    uploadFinish: fs('fs/upload/finish/:upload_id', 'POST'),
    uploadAbort: fs('fs/upload/abort/:upload_id', 'POST'),
    uploadDirs: fs('fs/upload/dirs', 'POST'),
    batchMove: fs('files/batch-move', 'POST'),
    batchCopy: fs('files/batch-copy', 'POST'),
    fileRename: fs('files/:ino/rename', 'POST'),
    fileAcl: fs('files/:ino/acl', 'PUT'),
    fileLinkStatus: fs('files/:ino/link-status', 'GET'),
    fileShares: fs('files/:ino/shares', 'GET', 'POST'),
    fileRotate: fs('files/:uuid/rotate', 'POST'),
    /** The user's corrections of a transcript or of a picture's text. */
    fileCorrections: fs('files/:uuid/corrections', 'GET', 'PATCH', 'DELETE'),
    /** Uses the correction of an earlier content for the file as it is now. */
    fileCorrectionsReuse: fs('files/:uuid/corrections/reuse', 'POST'),
    fileSummaryEvents: fs('files/:uuid/summary/events', 'GET'),
    /** The collaborative editor's socket (`?client_id=`). */
    fileEditorSocket: fs('files/:uuid/editor/ws', 'GET'),
    fileEditorSave: fs('files/:uuid/editor/save', 'POST'),
    wopiToken: fs('wopi/token/:uuid', 'GET'),

    // ── One file, for its owner or a share's visitor ────────────────────────
    /** The bytes; PUT saves text (the owner only). */
    file: shared('files/:uuid', 'GET', 'PUT'),
    /** A reference inside the file (`?path=`), resolved against its folder. */
    fileRelative: shared('files/:uuid/relative', 'GET'),
    /** The bytes with the file's name last, for a reader that takes the extension from the URL. */
    fileNamed: shared('files/:uuid/:filename', 'GET'),
    fileThumbnail: shared('files/:uuid/thumbnail', 'GET'),
    filePreview: shared('files/:uuid/preview', 'GET'),
    /** A video's seek-bar frames: where they are (`StoryboardLayout`), and the picture (`?v=` its content version). */
    fileStoryboard: shared('files/:uuid/storyboard', 'GET'),
    fileStoryboardImage: shared('files/:uuid/storyboard/image', 'GET'),
    fileRichMetadata: shared('files/:uuid/metadata/rich', 'GET'),
    fileOcr: shared('files/:uuid/metadata/ocr', 'GET'),
    fileTranscript: shared('files/:uuid/transcript', 'GET'),
    fileSubtitleTranslate: shared('files/:uuid/subtitle-translate', 'POST'),
    /** The instrumental of a video's sound for a dub: a job, followed through `jobs`. */
    fileDub: shared('files/:uuid/dub', 'POST'),
    fileArchiveContents: shared('files/:uuid/archive/contents', 'GET'),
    /** One entry of an archive (`?path=`). */
    fileArchiveExtract: shared('files/:uuid/archive/extract', 'GET'),
    fileRomDetect: shared('files/:uuid/rom/detect', 'GET'),
    fileSqliteTables: shared('files/:uuid/sqlite/tables', 'GET'),
    fileSqliteTable: shared('files/:uuid/sqlite/tables/:table/content', 'GET'),
    /** The decks and first notes of an Anki package, read on the server. */
    fileAnkiCards: shared('files/:uuid/anki/cards', 'GET'),
    /** The folders and messages of an Outlook data file or an OLM export, read on the server. */
    fileMailArchive: shared('files/:uuid/mail/archive', 'GET'),
    /** `GET ?uuid=` one item (a folder as a ZIP), `POST { uuids }` a selection as one ZIP. */
    download: shared('download', 'GET', 'POST'),
    /** A score's text (ABC, YuE2's dialect) as the score viewer draws it (`ScoreRender`); kept nowhere. */
    musicScoreRender: shared('music/score/render', 'POST'),

    // ── The gallery, for its owner or a share's visitor ─────────────────────
    photoSearch: shared('photos/search', 'POST'),
    photoSummary: shared('photos/summary', 'GET'),
    photoCameras: shared('photos/cameras', 'GET'),
    photoPlaces: shared('photos/places', 'GET'),
    photoEvents: shared('photos/events', 'GET'),
    photoAsset: shared('photos/assets/:id', 'GET'),
    photoAssetByFile: shared('photos/assets/by-file/:uuid', 'GET'),
    /** POST names a new person (the owner only). */
    photoPeople: shared('photos/people', 'GET', 'POST'),
    photoFaceClusters: shared('photos/face-clusters', 'GET'),
    photoFaceThumbnail: shared('photos/faces/:id/thumbnail', 'GET'),
    photoSimilarityGroups: shared('photos/similarity/groups', 'GET'),

    // ── The gallery, the owner's changes ────────────────────────────────────
    photoIndexSettings: fs('photos/index-settings', 'GET', 'PATCH'),
    photoAssetPreviewRegenerate: fs('photos/assets/:id/preview/regenerate', 'POST'),
    photoPerson: fs('photos/people/:id', 'PATCH', 'DELETE'),
    photoPersonMerge: fs('photos/people/:id/merge', 'POST'),
    photoFaceClusterPerson: fs('photos/face-clusters/:id/person', 'POST'),
    photoFaceMove: fs('photos/faces/:id/move', 'POST'),
    photoFaceNotAFace: fs('photos/faces/:id/not-a-face', 'POST'),
    photoPersonGroups: fs('photos/person-groups', 'GET', 'POST'),
    photoPersonGroup: fs('photos/person-groups/:id', 'PATCH', 'DELETE'),
    photoPersonGroupMembersMove: fs('photos/person-groups/:id/members/move', 'POST'),
    photoPersonGroupMembersUnassign: fs('photos/person-groups/members/unassign', 'POST'),
    photoAlbums: fs('photos/albums', 'GET', 'POST'),
    photoAlbum: fs('photos/albums/:id', 'GET', 'PATCH', 'DELETE'),
    photoAlbumItems: fs('photos/albums/:id/items', 'POST', 'DELETE'),
    photoAlbumCover: fs('photos/albums/:id/cover', 'PUT'),
    photoAlbumShares: fs('photos/albums/:id/shares', 'GET', 'POST'),

    // ── Shares and published pages (the owner) ──────────────────────────────
    shares: fs('shares', 'GET'),
    share: fs('shares/:token', 'DELETE'),
    /** `GET ?inode_id=` the pages of a file; POST publishes one. */
    pages: fs('pages', 'GET', 'POST'),
    page: fs('pages/:slug', 'DELETE'),

    // ── A share, for its visitor ────────────────────────────────────────────
    shareInfo: pub('shares/:token/info', 'GET'),
    shareVerify: pub('shares/:token/verify', 'POST'),
    /** `?uuid=` the folder; the share's root without. */
    shareChildren: pub('shares/:token/children', 'GET'),
    /** Server-sent events: `resync` when what the share shows changed. */
    shareEvents: pub('shares/:token/events', 'GET'),
    /** A shared conversation of the AI chat, read only (chat-share-link-2026-11-22.md): `?before=` the page above. */
    shareChat: pub('shares/:token/chat', 'GET'),
    shareChatEvents: pub('shares/:token/chat/events', 'GET'),
    shareChatMessageDetails: pub('shares/:token/chat/messages/:message_id/details', 'GET'),
    shareChatAttachment: pub('shares/:token/chat/attachments/:attachment_id', 'GET'),
    /** `aiChatAttachmentOffice`, for the link's visitor. */
    shareChatAttachmentOffice: pub('shares/:token/chat/attachments/:attachment_id/office', 'GET'),
    shareUpload: pub('shares/:token/upload', 'POST'),
    shareUploadInit: pub('shares/:token/upload/init', 'POST'),
    shareUploadChunk: pub('shares/:token/upload/chunk/:upload_id', 'POST'),
    shareUploadFinish: pub('shares/:token/upload/finish/:upload_id', 'POST'),
    shareUploadAbort: pub('shares/:token/upload/abort/:upload_id', 'POST'),
    shareDirectories: pub('shares/:token/directories', 'POST'),
    shareFiles: pub('shares/:token/files', 'DELETE'),
    shareFilesRename: pub('shares/:token/files/rename', 'POST'),
    shareWopiToken: pub('shares/:token/wopi-token', 'GET'),

    // ── The AI chat ─────────────────────────────────────────────────────────
    aiChat: fs('ai/chat', 'POST'),
    aiChatStop: fs('ai/chat/stop', 'POST'),
    /** A message for the turn that is answering (chat-steer-and-stop-restore-2026-11-23.md). */
    aiChatSteer: fs('ai/chat/steer', 'POST'),
    /** `?limit=&offset=` */
    aiChatSessions: fs('ai/chat/sessions', 'GET', 'POST'),
    /** GET `?before=<message id>&limit=`: one page of the messages, newest first page. */
    aiChatSession: fs('ai/chat/sessions/:session_id', 'GET', 'PATCH', 'DELETE'),
    /** `?part=thinking|trace`: what a message's folded parts hold. */
    aiChatMessageDetails: fs('ai/chat/sessions/:session_id/messages/:message_id/details', 'GET'),
    aiChatSessionTruncate: fs('ai/chat/sessions/:session_id/truncate', 'POST'),
    /** `{message_id}`: another version of a message the user edited, put back on the line (chat-message-edit-branch-2026-11-30.md). */
    aiChatSessionVersions: fs('ai/chat/sessions/:session_id/versions', 'POST'),
    /** The next message the box offers after an answer, or null (chat-input-suggestion-2026-11-28.md). */
    aiChatSessionSuggestion: fs('ai/chat/sessions/:session_id/suggestion', 'POST'),
    /** The owner's links to a conversation; POST makes one (chat-share-link-2026-11-22.md). */
    aiChatSessionShares: fs('ai/chat/sessions/:session_id/shares', 'GET', 'POST'),
    /** Join a turn that is still running, from its first event. 204 when none is. */
    aiChatSessionStream: fs('ai/chat/sessions/:session_id/stream', 'GET'),
    /** `?q=&limit=`: the caller's conversations that mention every word. */
    aiChatSearch: fs('ai/chat/search', 'GET'),
    /** The canvas's design systems: the app's and the caller's own (design-workspace-2026-11-23.md D3). */
    /** `{source, html, title?, made}`: a version the user made on the canvas, kept without the model. */
    aiChatSessionDesigns: fs('ai/chat/sessions/:session_id/designs', 'POST'),
    aiChatSessionDesignExport: fs('ai/chat/sessions/:session_id/designs/export', 'POST'),
    aiChatSessionDesignImport: fs('ai/chat/sessions/:session_id/designs/import', 'POST'),
    /** The caller's schedules (`ChatSchedules`); `POST` a `ChatScheduleInput` (chat-design-memory-schedule-2026-11-23.md S1). Each answers the list. */
    aiChatSchedules: fs('ai/chat/schedules', 'GET', 'POST'),
    aiChatSchedule: fs('ai/chat/schedules/:id', 'PUT', 'DELETE'),
    /** Run it now, outside its times (202). */
    aiChatScheduleRun: fs('ai/chat/schedules/:id/run', 'POST'),
    /** What the chat remembers of the caller (`ChatMemories`); `POST {text}` a note of their own (chat-design-memory-schedule-2026-11-23.md M1). */
    aiChatMemories: fs('ai/chat/memories', 'GET', 'POST'),
    /** `{enabled}`: the caller's switch of the memory; answers the list. */
    aiChatMemoriesEnabled: fs('ai/chat/memories/enabled', 'PUT'),
    /** Remove one note; answers the list. */
    aiChatMemory: fs('ai/chat/memories/:id', 'DELETE'),
    /** The caller's own instructions to the chat (`ChatPreferences`). */
    aiChatPreferences: fs('ai/chat/preferences', 'GET', 'PUT'),
    /** The files of all of the caller's conversations, newest first (`ChatFileList`; `?origin=uploaded|generated`, `?before=` the page before's `next`) (chat-files-view-2026-12-15.md). */
    aiChatFiles: fs('ai/chat/files', 'GET'),
    /** A file of a conversation, read through the conversation (`?preview=1`: a lighter picture); another conversation's id is not found (chat-file-isolation-2026-11-20.md). */
    /** The browser's tools run on this tab: it claims a call of a turn (204 once, 409 when taken), then answers it (browser-b1b-2026-11-20.md). */
    aiChatBrowserLive: fs('ai/chat/sessions/:session_id/browser/live', 'GET'),
    aiChatAttachment: fs('ai/chat/sessions/:session_id/attachments/:attachment_id', 'GET'),
    /** `{parent_path}`: a file of a conversation copied into a folder the user chose (chat-files-2026-10-30.md). */
    aiChatAttachmentSave: fs('ai/chat/sessions/:session_id/attachments/:attachment_id/save', 'POST'),
    /** `{identifier, access_token}`: Collabora's WOPI for a file of a conversation, read only (chat-attachment-office-2026-11-30.md). */
    aiChatAttachmentOffice: fs('ai/chat/sessions/:session_id/attachments/:attachment_id/office', 'GET'),
    /** The words a camera frame left in a message, deleted (chat-camera-text-2026-10-30.md). */
    aiChatCameraWords: fs('ai/chat/sessions/:session_id/attachments/:attachment_id/camera-words', 'DELETE'),
    /** The call's full-duplex dialogue with a speech-to-speech model: a WebSocket (voice-call-dialogue-2026-11-21.md). */
    aiChatDialogue: fs('ai/chat/sessions/:session_id/dialogue', 'GET'),
    /** Audio / video for the next message, streamed ahead of it. */
    aiChatUploads: fs('ai/chat/uploads', 'POST'),
    aiChatTranscribe: fs('ai/chat/transcribe', 'POST'),
    /** `{text, voice, speed}` → one WAV, kept nowhere (chat-features-2026-10-22.md F). */
    aiSpeech: fs('ai/speech', 'POST'),
    /** Whether there is a speech engine, its voices and its credits. */
    aiSpeechEngine: fs('ai/speech/engine', 'GET'),
    aiChatUpload: fs('ai/chat/uploads/:upload_id', 'GET'),
    aiOperationsExecute: fs('ai/operations/execute', 'POST'),
    /** The administrator makes the RAG index again for the embedding model AI-Router now answers with (ai-router-2026-11-01.md C2). */
    aiEmbeddingReindex: fs('ai/embedding/reindex', 'POST'),
    aiStatus: fs('ai/status', 'GET'),
    /** What a turn can do now: the chat server's capabilities, as the backend last heard them (503 while there is none). */
    aiChatCapabilities: fs('ai/chat/capabilities', 'GET'),
    /** The administrator's view of the chat engine: each MCP server's state and tools, each external API's last answer. */
    aiChatEngine: fs('ai/chat/engine', 'GET'),
    /** `?mode=preview|full` */
    aiSummary: fs('ai/summary/:uuid', 'GET'),

    // ── Jobs the user waits for ─────────────────────────────────────────────
    jobs: fs('jobs', 'GET', 'POST'),
    job: fs('jobs/:job_id', 'GET', 'DELETE'),
    jobDownload: fs('jobs/:job_id/download', 'GET'),
    jobCapabilities: fs('jobs/capabilities', 'GET'),
    jobSeparationModels: fs('jobs/separation/models', 'GET'),
    jobEvents: fs('jobs/events', 'GET'),

    // ── Administration and the system ───────────────────────────────────────
    config: fs('config', 'GET', 'PATCH'),
    configAiBackends: fs('config/ai-backends', 'GET'),
    configFavicon: fs('config/favicon', 'POST'),
    adminMounts: fs('admin/mounts', 'GET'),
    adminMount: fs('admin/mounts/:id', 'DELETE'),
    /** `?limit=&since_id=&before_id=` */
    logs: fs('logs', 'GET'),
    /** `?since_id=` */
    logEvents: fs('logs/events', 'GET'),
    tasksStatus: fs('tasks/status', 'GET'),
    /** `?queue=` */
    tasksFailed: fs('tasks/failed', 'GET'),
    /** `{ queue }` or `{ id }`: parked tasks queued again. */
    tasksFailedRetry: fs('tasks/failed/retry', 'POST'),
    tasksEvents: fs('tasks/events', 'GET'),
    smbStatus: fs('smb/status', 'GET'),
    smbEnable: fs('smb/enable', 'POST'),
    systemStats: fs('system/stats', 'GET'),
    systemDiskUsage: fs('system/disk-usage', 'GET'),
    systemServices: fs('system/services', 'GET'),
    /** What the backend is built from (the sidebar): for everyone signed in. */
    systemVersion: fs('system/version', 'GET'),
    systemSpeedTest: fs('system/speed-test', 'GET'),
    systemFuseBenchmark: fs('system/fuse-benchmark', 'POST'),

    // ── Without a session ───────────────────────────────────────────────────
    shellConfig: pub('config/shell', 'GET'),
    branding: pub('branding/:name', 'GET'),
    wopiSrc: pub('wopi/src/:identifier', 'GET'),
    setup: route('setup', '', 'POST'),
    setupStatus: route('setup', 'status', 'GET'),
    setupDefaults: route('setup', 'defaults', 'GET'),
    setupFavicon: route('setup', 'favicon', 'POST'),
    authLogin: route('root', 'auth/login', 'GET'),
    authLogout: route('root', 'auth/logout', 'POST'),
    /** Where the identity provider sends the browser back; written into the settings, not fetched. */
    authCallback: route('root', 'auth/callback', 'GET'),
    googleDriveOAuthStart: route('root', 'google-drive/oauth/start', 'POST'),
    /** Where Google sends the browser back; written into the settings, not fetched. */
    googleDriveOAuthCallback: route('root', 'google-drive/oauth/callback', 'GET'),
    /** The WOPI host endpoint Collabora calls back on; handed to it, not fetched. */
    wopiFile: route('root', 'wopi/files/:uuid', 'GET'),
} as const;

type ParamName<P extends string> =
    P extends `${string}:${infer Name}/${infer Rest}` ? Name | ParamName<Rest>
        : P extends `${string}:${infer Name}` ? Name
            : never;

export type RouteParams<P extends string> = { readonly [K in ParamName<P>]: string | number };

export type QueryParams = Record<string, string | number | boolean | null | undefined>;

export type UrlOptions<M extends Mount> = {
    /** Added as `?…`; empty, null and undefined values are left out. */
    query?: QueryParams;
} & (M extends 'shared'
    ? { /** A share's visitor reads the route from the share's root. */ share?: string }
    : { share?: never });

type UrlArgs<P extends string, M extends Mount> = [ParamName<P>] extends [never]
    ? [options?: UrlOptions<M>]
    : [params: RouteParams<P>, options?: UrlOptions<M>];

const SHARES_ROOT = '/api/v1/public/shares';
const MOUNTS: Record<Exclude<Mount, 'shared'>, string> = {
    fs: '/api/fs',
    public: '/api/v1/public',
    setup: '/api/setup',
    root: '/api',
};

/** `?a=1&b=x`, without the empty values, or nothing. */
export const queryString = (params: QueryParams = {}): string => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null || value === '') continue;
        search.set(key, String(value));
    }
    const encoded = search.toString();
    return encoded ? `?${encoded}` : '';
};

/** Where a mounted route starts, for the owner or the share `share`. */
const mountRoot = (mount: Mount, share: string | undefined) => {
    if (mount !== 'shared') return MOUNTS[mount];
    return share ? `${SHARES_ROOT}/${encodeURIComponent(share)}` : MOUNTS.fs;
};

/** The URL of `route` with its parameters (each encoded), for the owner or a share. */
export function apiUrl<P extends string, M extends Mount>(route: Route<P, M>, ...args: UrlArgs<P, M>): string {
    const hasParams = route.path.includes(':');
    const params = (hasParams ? args[0] : undefined) as Record<string, string | number> | undefined;
    const options = (hasParams ? args[1] : args[0]) as { query?: QueryParams; share?: string } | undefined;
    const path = route.path.replace(/:([A-Za-z_]+)/g, (_, name: string) => {
        const value = params?.[name];
        return encodeURIComponent(value === undefined ? '' : String(value));
    });
    const root = mountRoot(route.mount, options?.share);
    return `${path ? `${root}/${path}` : root}${queryString(options?.query)}`;
}

/** Whether `url` is a file route (`files/:uuid/…`) of the owner or of a share: a reference the viewers resolve. */
export const isFileRouteUrl = (url: string) => url.startsWith(`${MOUNTS.fs}/files/`) || url.startsWith(`${SHARES_ROOT}/`);
