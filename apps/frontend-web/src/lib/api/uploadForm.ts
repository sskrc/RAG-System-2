/**
 * The multipart body of an upload (`/fs/upload`, a share's `/upload`).
 *
 * The server acts on `file` as it streams in, so everything that steers the
 * upload has to come before it, and it now refuses one that comes after. The
 * Web appended `overwrite` after the file, so "overwrite" in the conflict
 * dialog never took effect and the dialog came back forever (PA-11). Every
 * caller builds the form here, so the order cannot drift again.
 */
export interface UploadFormFields {
    /** The folder, by inode (the signed-in upload). */
    parentId?: number;
    /** The folder, by uuid (a public share's upload). */
    parentUuid?: string;
    /** A relative path below the folder, for folder uploads. */
    path?: string;
    overwrite?: boolean;
    file: Blob;
    /** The name to store; defaults to the File's own. */
    filename?: string;
}

export const buildUploadForm = ({ parentId, parentUuid, path, overwrite, file, filename }: UploadFormFields): FormData => {
    const form = new FormData();
    if (parentId !== undefined) form.append('parent_id', String(parentId));
    if (parentUuid !== undefined) form.append('parent_uuid', parentUuid);
    if (path) form.append('path', path);
    if (overwrite !== undefined) form.append('overwrite', String(overwrite));
    if (filename !== undefined) {
        form.append('file', file, filename);
    } else {
        form.append('file', file);
    }
    return form;
};
