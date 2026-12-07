/**
 * Decoding the text of a CHM's pages and table of contents. A CHM says its code page by the language id in its
 * header (the "LCID" the help compiler was given), and each page may say its own with a `<meta charset>`.
 */

/** A Windows language id to the legacy encoding its documents are written in. */
const encodingOfLcid = (lcid: number): string => {
    if (lcid === 0x804 || lcid === 0x1004) return 'gbk';
    if (lcid === 0x404 || lcid === 0xc04 || lcid === 0x1404) return 'big5';
    switch (lcid & 0x3ff) {
        case 0x11: return 'shift_jis';
        case 0x12: return 'euc-kr';
        case 0x19: case 0x22: case 0x23: case 0x2f: return 'windows-1251';
        case 0x05: case 0x0e: case 0x15: case 0x18: case 0x1a: case 0x1b: case 0x24: return 'windows-1250';
        case 0x08: return 'windows-1253';
        case 0x1f: return 'windows-1254';
        case 0x0d: return 'windows-1255';
        case 0x01: case 0x29: return 'windows-1256';
        case 0x25: case 0x26: case 0x27: return 'windows-1257';
        case 0x2a: return 'windows-1258';
        case 0x1e: return 'windows-874';
        default: return 'windows-1252';
    }
};

const isKnown = (label: string): boolean => {
    try { new TextDecoder(label); return true; } catch { return false; }
};

const isUtf8 = (bytes: Uint8Array): boolean => {
    try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return true; } catch { return false; }
};

/** The page as text: its own `charset` if it names one, else UTF-8 when the bytes are valid UTF-8 beyond ASCII, else the archive's language. */
export function decodePage(bytes: Uint8Array, lcid: number): string {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
    const declared = /charset\s*=\s*["']?\s*([\w:.-]+)/i.exec(head)?.[1]?.toLowerCase();
    if (declared && isKnown(declared)) return new TextDecoder(declared).decode(bytes);
    if (bytes.some((b) => b > 0x7f) && isUtf8(bytes)) return new TextDecoder('utf-8').decode(bytes);
    return new TextDecoder(encodingOfLcid(lcid)).decode(bytes);
}

export interface TocNode {
    title: string;
    /** A path in the archive, or null for a heading with no page. */
    local: string | null;
    children: TocNode[];
}

const param = (object: Element, name: string): string | null => {
    for (const p of Array.from(object.querySelectorAll('param'))) {
        if (p.getAttribute('name')?.toLowerCase() === name) return p.getAttribute('value');
    }
    return null;
};

/** The table of contents (`.hhc`): `<UL>` of `<LI><OBJECT type="text/sitemap"><param name="Name"|"Local">`, nested by `<UL>`. */
export function parseToc(html: string): TocNode[] {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const walk = (list: Element, depth: number): TocNode[] => {
        const nodes: TocNode[] = [];
        if (depth > 40) return nodes;
        for (const child of Array.from(list.children)) {
            const tag = child.tagName.toLowerCase();
            if (tag === 'li') {
                const object = Array.from(child.children).find((c) => c.tagName.toLowerCase() === 'object');
                const node: TocNode = {
                    title: (object && param(object, 'name')) || '',
                    local: (object && param(object, 'local')) || null,
                    children: [],
                };
                for (const sub of Array.from(child.children)) if (sub.tagName.toLowerCase() === 'ul') node.children.push(...walk(sub, depth + 1));
                if (node.title || node.local) nodes.push(node);
            } else if (tag === 'ul') {
                // a list that follows its heading instead of sitting inside it
                const target = nodes.length ? nodes[nodes.length - 1].children : nodes;
                target.push(...walk(child, depth + 1));
            }
        }
        return nodes;
    };
    const root = doc.querySelector('ul');
    return root ? walk(root, 0) : [];
}
