/**
 * Which `.nc`, `.nc4`, `.mat`, `.set`, `.h5`, `.hdf5` and `.hd5` files are the HDF5 viewer's.
 *
 * All of them share the extension with something else: NetCDF-3 and G-code (`.nc`), MATLAB levels 4 and 5 and a
 * Unity material (`.mat`), EEGLAB's MAT v5 (`.set`), a Keras model (`.h5`, Netron's). What decides is the HDF5 signature, which
 * sits at the start of the file or after a user block of 512 bytes or a power of two beyond (MAT v7.3 and
 * EEGLAB's v7.3 `.set` have 512). A Keras model is HDF5 as well; its root attributes (`keras_version`, `model_config`,
 * `layer_names`) are in the first object header, so they show up in the head, and Netron keeps those.
 */

const SIGNATURE = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];

const signatureAt = (head: Uint8Array, at: number): boolean => at + SIGNATURE.length <= head.length && SIGNATURE.every((b, i) => head[at + i] === b);

/** The head starts an HDF5 file, with or without a user block. */
const hasHdf5Signature = (head: Uint8Array): boolean => {
    if (signatureAt(head, 0)) return true;
    for (let at = 512; at + SIGNATURE.length <= head.length; at *= 2) if (signatureAt(head, at)) return true;
    return false;
};

const KERAS_MARKS = ['keras_version', 'model_config', 'layer_names'];

const looksLikeKeras = (head: Uint8Array): boolean => {
    const text = new TextDecoder('latin1').decode(head);
    return KERAS_MARKS.some((mark) => text.includes(mark));
};

/** The extensions the registry's sniff applies to; the others (`nwb`, `snirf`, `h5ad`, ...) are taken unseen. */
export const HDF5_SHARED_EXTENSIONS = ['nc', 'nc4', 'mat', 'set', 'h5', 'hdf5', 'hd5'];

export function sniffHdf5(head: Uint8Array, filename: string): boolean {
    if (!hasHdf5Signature(head)) return false;
    return /\.(?:h5|hdf5|hd5)$/i.test(filename) ? !looksLikeKeras(head) : true;
}
