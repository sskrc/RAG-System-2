// Small helpers over DOMParser for the XML headers of CZI, LIF and XISF.

export function parseXml(text: string): Document {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) throw new Error('XML header does not parse');
    return doc;
}

/** Child elements of `el` by tag name (not deeper). */
export const childrenNamed = (el: Element, name: string): Element[] => Array.from(el.children).filter((c) => c.tagName === name);

/** Decodes UTF-8 or UTF-16 (by BOM) text, dropping the BOM and trailing NULs. */
export function decodeText(bytes: Uint8Array): string {
    let enc = 'utf-8';
    let from = 0;
    if (bytes[0] === 0xff && bytes[1] === 0xfe) { enc = 'utf-16le'; from = 2; }
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) { enc = 'utf-16be'; from = 2; }
    else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) from = 3;
    return new TextDecoder(enc).decode(bytes.subarray(from)).replace(/\0+$/, '');
}
