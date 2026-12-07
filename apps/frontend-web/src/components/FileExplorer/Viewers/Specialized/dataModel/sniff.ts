import { looksLikeLmdb } from './lmdb';
import { looksLikeMat } from './mat';
import { looksLikeUml } from './uml';

// The extensions the data-model viewer shares with something else, decided on the head of the file:
// `.mat` is also a Unity material and plain text, `.uml` is also PlantUML source, and many files named
// `.lmdb` are text (a package manager's list), not a database. `.mdb` reaches this viewer only as LMDB's
// `data.mdb` (a registry file name), and an Access database of that name is not LMDB.

/** The extensions `sniffDataModel` decides. */
export const DATA_MODEL_SHARED_EXTENSIONS = ['mat', 'uml', 'lmdb', 'mdb'];

export function sniffDataModel(head: Uint8Array, filename: string): boolean {
    const ext = (filename.split('.').pop() ?? '').toLowerCase();
    switch (ext) {
        case 'mat': return looksLikeMat(head);
        case 'uml': return looksLikeUml(head, filename);
        case 'lmdb': case 'mdb': return looksLikeLmdb(head);
        default: return true;
    }
}
