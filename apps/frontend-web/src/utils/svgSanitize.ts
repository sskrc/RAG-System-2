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

/**
 * The wrapper the fragment is re-parsed inside.
 *
 * `xmlns:xlink` is not optional. Callers hand us the INSIDE of an `<svg>` —
 * they strip the root element to re-parent the geometry — and the root is
 * where the generator declared its namespaces. We parse as `image/svg+xml`,
 * which is real XML: an undeclared prefix is a fatal error, not a warning, so
 * a single `xlink:href` anywhere in the fragment fails the whole parse and
 * this function returns '' for the entire layer.
 *
 * That is not hypothetical. gerber-to-svg puts every pad in `<defs>` and
 * places it with `<use xlink:href="#...">`, so before this declaration was
 * here, every Gerber layer carrying a pad — which is every copper, mask,
 * paste and drill layer of every real board — came back empty. Only the
 * silkscreen and the outline, which happen to be pure strokes, survived, and
 * the viewer drew those and looked plausible. Nothing logs when it happens.
 */
const WRAPPER_OPEN =
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">';

export function sanitizeSvgMarkup(markup: string): string {
    if (!markup) return '';
    let doc: Document;
    try {
        doc = new DOMParser().parseFromString(`${WRAPPER_OPEN}${markup}</svg>`, 'image/svg+xml');
    } catch {
        return '';
    }
    if (doc.querySelector('parsererror')) return '';

    const root = doc.documentElement;
    scrubSvgTree(root);
    return root.innerHTML;
}

/**
 * The same cleaning, applied in place to an SVG element that is about to be
 * inserted into the app document -- e.g. what @viz-js/viz renders, where a
 * node's `URL` attribute becomes `<a xlink:href="javascript:...">` verbatim.
 * Returns the element for chaining.
 */
export function sanitizeSvgElement<T extends Element>(element: T): T {
    scrubSvgTree(element);
    return element;
}

function scrubSvgTree(root: Element): void {
    const doc = root.ownerDocument;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    const toRemove: Element[] = [];
    let node: Element | null = root;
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
}
