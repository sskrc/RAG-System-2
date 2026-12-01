import FullPreviewOverlay from '../components/FileExplorer/FullPreviewOverlay';
import type { DetachedFile, PreviewOpenAt } from '../components/FileExplorer/Preview/previewTypes';

/**
 * The page the chat's `view_file` draws a file in, in the user's browser on
 * the server (chat-view-file-as-image-2026-12-01.md). It is the explorer's own
 * preview, as a share's visitor sees it: the same choice of viewer
 * (`planPreviewBody`, `chooseViewer`) and the same viewers, so a viewer added
 * to the explorer is one this page draws. The server answers every request of
 * the page itself; the file is read through a share's routes under a grant
 * that holds only inside the server's call (`api::view_grant`), or, for a file
 * of a conversation, from one URL of its bytes.
 *
 * What it is given, in the address:
 * - `token` and `uuid`: a file of the explorer, through the grant;
 * - `bytes`: a file of a conversation, only its bytes (`DetachedFile`);
 * - `name` (the file's name), `size`, `mime`;
 * - where to open it (`PreviewOpenAt`): `page`, `seconds`, `view`.
 *
 * The server reads the body's state from `[data-preview-body]` (and which of
 * `page`, `seconds`, `view` its viewer took, `data-preview-takes`). The preview
 * is `still`: a viewer that moves by itself holds still for the picture.
 */
const fileViewFromAddress = (search: string) => {
    const query = new URLSearchParams(search);
    const number = (key: string) => {
        const value = Number(query.get(key));
        return query.get(key) !== null && Number.isFinite(value) ? value : undefined;
    };
    const name = query.get('name') || 'file';
    const openAt: PreviewOpenAt = {};
    const page = number('page');
    if (page !== undefined && Number.isInteger(page) && page >= 1) openAt.page = page;
    const seconds = number('seconds');
    if (seconds !== undefined && seconds >= 0) openAt.seconds = seconds;
    const view = query.get('view');
    if (view) openAt.view = view;
    const bytes = query.get('bytes');
    const detached: DetachedFile | undefined = bytes
        ? { id: 'view', url: bytes, size: number('size') ?? 0, mime: query.get('mime') || undefined }
        : undefined;
    return {
        name,
        token: query.get('token') || undefined,
        uuid: query.get('uuid') || undefined,
        detached,
        openAt,
    };
};

const FileView = () => {
    const { name, token, uuid, detached, openAt } = fileViewFromAddress(window.location.search);
    if (detached) {
        return <FullPreviewOverlay filename={name} detachedFile={detached} openAt={openAt} still isPersistent hideCloseButton onClose={() => {}} />;
    }
    return <FullPreviewOverlay fileUuid={uuid} filename={name} shareToken={token} openAt={openAt} still isPersistent hideCloseButton onClose={() => {}} />;
};

export default FileView;
