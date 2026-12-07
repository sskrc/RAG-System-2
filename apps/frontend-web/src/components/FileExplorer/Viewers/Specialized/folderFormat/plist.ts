import { parseBinaryPlist, type PlistValue } from '../../Code/binaryPlist';

// The property lists the folder formats keep their facts in (`Info.plist`,
// `metainfo.plist`, `glyphs/contents.plist`): XML or binary, as a plain value.

const MAX_DEPTH = 40;

const fromXml = (el: Element, depth: number): PlistValue => {
    if (depth > MAX_DEPTH) return null;
    switch (el.tagName.toLowerCase()) {
        case 'dict': {
            const out: { [key: string]: PlistValue } = {};
            const children = Array.from(el.children);
            for (let i = 0; i + 1 < children.length; i += 2) {
                if (children[i].tagName.toLowerCase() === 'key') out[children[i].textContent ?? ''] = fromXml(children[i + 1], depth + 1);
            }
            return out;
        }
        case 'array':
            return Array.from(el.children).map((child) => fromXml(child, depth + 1));
        case 'integer':
        case 'real':
            return Number(el.textContent ?? '0');
        case 'true':
            return true;
        case 'false':
            return false;
        default:
            return el.textContent ?? '';
    }
};

/** The value of a property list in either form; null when the bytes are not one. */
export function readPlist(bytes: Uint8Array): PlistValue {
    try {
        if (bytes.length > 8 && bytes[0] === 0x62 && bytes[1] === 0x70) {
            return parseBinaryPlist(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
        }
        const doc = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'text/xml');
        const root = doc.documentElement;
        if (doc.getElementsByTagName('parsererror').length > 0 || root.tagName.toLowerCase() !== 'plist' || !root.firstElementChild) return null;
        return fromXml(root.firstElementChild, 0);
    } catch {
        return null;
    }
}

export const plistDict = (value: PlistValue | undefined): { [key: string]: PlistValue } | null =>
    value && typeof value === 'object' && !Array.isArray(value) ? value : null;
