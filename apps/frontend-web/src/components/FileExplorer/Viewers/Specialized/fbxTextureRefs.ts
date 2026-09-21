// The folder an FBX records for each texture — which three.js throws away.
//
// An FBX stores both an absolute `Filename` and a `RelativeFilename`
// (`texture\body.png`). `FBXLoader.parseImages` reduces whichever it uses to
// its basename (`images[id].split('\\').pop()`), because an absolute path from
// someone else's machine is useless. That leaves the loader asking for
// `body.png` when the file is really at `texture/body.png`, and no amount of
// resolving can guess the folder back.
//
// So the folder is read out of the file itself here, and handed to the resolver
// as a remap. Nothing is guessed: a basename that two different folders claim is
// dropped, and the reference is then resolved as written.

/** `NameLen` byte + this token + `S` + u32 length + bytes, in a binary FBX. */
const BINARY_TOKEN = 'RelativeFilename';
/** `RelativeFilename: "texture\body.png"`, in an ASCII FBX. */
const ASCII_PATTERN = /RelativeFilename:\s*"([^"]*)"/g;

const basenameOf = (path: string) => path.replace(/\\/g, '/').split('/').pop() || path;

const isBinaryFbx = (bytes: Uint8Array) => {
    // "Kaydara FBX Binary  \0"
    const magic = 'Kaydara FBX Binary';
    if (bytes.length < magic.length) return false;
    for (let index = 0; index < magic.length; index += 1) {
        if (bytes[index] !== magic.charCodeAt(index)) return false;
    }
    return true;
};

const readBinaryReferences = (bytes: Uint8Array): string[] => {
    const found: string[] = [];
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const decoder = new TextDecoder('utf-8');
    const token = BINARY_TOKEN;
    const first = token.charCodeAt(0);

    for (let index = 0; index + token.length + 5 < bytes.length; index += 1) {
        if (bytes[index] !== first) continue;
        let matched = true;
        for (let offset = 1; offset < token.length; offset += 1) {
            if (bytes[index + offset] !== token.charCodeAt(offset)) {
                matched = false;
                break;
            }
        }
        if (!matched) continue;

        // The property that follows the node name: type `S`, then its length.
        const typeAt = index + token.length;
        if (bytes[typeAt] !== 'S'.charCodeAt(0)) continue;
        const length = view.getUint32(typeAt + 1, true);
        const start = typeAt + 5;
        // A texture path is short; anything else is a coincidental match.
        if (length === 0 || length > 4096 || start + length > bytes.length) continue;
        found.push(decoder.decode(bytes.subarray(start, start + length)));
        index = start + length - 1;
    }
    return found;
};

const readAsciiReferences = (text: string): string[] => {
    const found: string[] = [];
    for (const match of text.matchAll(ASCII_PATTERN)) {
        if (match[1]) found.push(match[1]);
    }
    return found;
};

/**
 * Lower-cased basename -> the path the FBX records for it, for the entries where
 * that adds a folder and is unambiguous.
 */
export const fbxRelativeTexturePaths = (buffer: ArrayBuffer): Map<string, string> => {
    const bytes = new Uint8Array(buffer);
    const references = isBinaryFbx(bytes)
        ? readBinaryReferences(bytes)
        // An ASCII FBX is a text file; only the head is needed, but it is small.
        : readAsciiReferences(new TextDecoder('utf-8').decode(bytes));

    const byBasename = new Map<string, string>();
    const ambiguous = new Set<string>();
    for (const reference of references) {
        // An ASCII FBX escapes its backslashes, so a doubled separator is normal.
        const normalized = reference.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
        const basename = basenameOf(normalized);
        if (!basename || basename === normalized) continue; // no folder to add
        const key = basename.toLowerCase();
        const known = byBasename.get(key);
        if (known && known !== normalized) {
            // Two folders claim the same name: resolve it as written instead.
            ambiguous.add(key);
            continue;
        }
        byBasename.set(key, normalized);
    }
    for (const key of ambiguous) byBasename.delete(key);
    return byBasename;
};

/** The remap `createAssetResolver` takes, built from one FBX's own records. */
export const fbxReferenceRemap = (byBasename: Map<string, string>) => (
    relativePath: string
): string | null => {
    // Only a reference the loader has already flattened: if it still carries a
    // folder, it is what the document said and is used as it stands.
    if (relativePath.includes('/')) return null;
    return byBasename.get(relativePath.toLowerCase()) ?? null;
};
