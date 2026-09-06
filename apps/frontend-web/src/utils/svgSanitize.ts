/**
 * Minimal SVG sanitizer for markup produced by third-party renderers
 * (gerber-to-svg, etc.) that we inject into the app document via
 * dangerouslySetInnerHTML. The generated markup is expected to be pure
 * geometry; anything that could execute or load foreign content is removed:
 * script / foreignObject / iframe-like elements, event handler attributes,
 * and javascript:/data: URLs in href-like attributes.
 */

const FORBIDDEN_ELEMENTS = new Set([
    'script',
    'foreignobject',
    'iframe',
    'object',
    'embed',
    'animate',
    'set',
    'style',
]);

const URL_ATTRIBUTES = new Set(['href', 'xlink:href', 'src']);

const SAFE_URL = /^(#|\/|https?:\/\/|blob:)/i;

export function sanitizeSvgMarkup(markup: string): string {
    if (!markup) return '';
    let doc: Document;
    try {
        doc = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${markup}</svg>`, 'image/svg+xml');
    } catch {
        return '';
    }
    if (doc.querySelector('parsererror')) return '';

    const root = doc.documentElement;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    const toRemove: Element[] = [];
    let node = walker.nextNode() as Element | null;
    while (node) {
        const tag = node.localName.toLowerCase();
        if (FORBIDDEN_ELEMENTS.has(tag)) {
            toRemove.push(node);
        } else {
            for (const attr of Array.from(node.attributes)) {
                const name = attr.name.toLowerCase();
                if (name.startsWith('on')) {
                    node.removeAttribute(attr.name);
                } else if (URL_ATTRIBUTES.has(name) && !SAFE_URL.test(attr.value.trim())) {
                    node.removeAttribute(attr.name);
                }
            }
        }
        node = walker.nextNode() as Element | null;
    }
    for (const el of toRemove) el.remove();

    return root.innerHTML;
}
