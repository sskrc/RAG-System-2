import { hasKind, type FileKind } from '../../../utils/fileExtensions';
import type { PreviewViewerContext } from '../Preview/previewTypes';

/**
 * The kinds (`FILE_KIND_EXTENSIONS`) of folders that the explorer opens in a
 * preview, as one file, instead of going into them: a Zarr store, a UFO font,
 * an EGI recording... A folder named for one of these kinds is read by its
 * viewer through the folder's own routes (`useFolderReader`), which offers
 * "open as folder" when the inside is not what the name says. Adding a format
 * is a kind here and a viewer row that takes it.
 */
const FOLDER_FORMAT_KINDS: readonly FileKind[] = ['zarr', 'ufo', 'mff', 'dsym', 'sparsebundle', 'logarchive', 'dra', 'fileGdb', 'kvStore', 'agilentRun'];

/** A folder that opens as a file, by its name. */
export const isFolderFormatName = (name: string): boolean =>
    FOLDER_FORMAT_KINDS.some((kind) => hasKind(name, kind));

/**
 * What a folder viewer's row passes (`props: folderViewerProps`): the folder's
 * inode number, which the owner's listing is named by, and the way out.
 */
export const folderViewerProps = (c: PreviewViewerContext) => ({
    folderIno: c.file?.id,
    onOpenAsFolder: c.onOpenAsFolder,
});

/** The way out only, for a viewer that takes no listing of its own (the biosignal viewer reads its parts by name). */
export const folderExitProps = (c: PreviewViewerContext) => ({
    onOpenAsFolder: c.onOpenAsFolder,
});

/** What a viewer of a file that reads its neighbours passes: the inode number of the folder holding the file. */
export const siblingViewerProps = (c: PreviewViewerContext) => ({
    siblingsIno: c.file?.parent_id,
});
