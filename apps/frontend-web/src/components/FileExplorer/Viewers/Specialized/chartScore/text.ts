/** Text files of games and old tools are UTF-8 or a legacy encoding of their country. */

export function decodeBytes(bytes: Uint8Array, legacy: string): string {
    // A BOM is not part of the text.
    const start = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    const body = start ? bytes.subarray(start) : bytes;
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(body);
    } catch {
        try {
            return new TextDecoder(legacy).decode(body);
        } catch {
            return new TextDecoder('utf-8').decode(body);
        }
    }
}

export const splitLines = (text: string): string[] => text.split(/\r\n|\r|\n/);

export const extOf = (filename: string): string => {
    const dot = filename.lastIndexOf('.');
    return dot < 0 ? '' : filename.slice(dot + 1).toLowerCase();
};
