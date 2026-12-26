/**
 * Minimal SVG sanitizer for markup produced by third-party renderers
 * (gerber-to-svg, etc.) that we inject into the app document via
 * dangerouslySetInnerHTML. The one copy: both Markdown image policies (the
 * file viewer's and the chat's) read `cssFetchesOutside` from here (a second
 * copy under `chat/ui/` differed only in its comments:
 * svg-sanitize-one-copy-2026-11-30.md). The generated markup is expected to be pure
 * geometry: only the elements of a drawing stay, without event handlers, without
 * styles that place a box on the page, and without any URL that is not a
 * reference inside the document.
 *
 * Geometry only ever points at itself (`<use href="#pad">`,
 * `mask="url(#clip)"`). An `<image>`, `<feImage>` or `<use>` naming anything
 * else would be fetched the moment the picture is shown, with nothing in the
 * app's CSP to stop it (security-review-2026-10-06.md SR-79). Only a link
 * (`<a>`) keeps an ordinary address, because it needs a click.
 */

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/**
 * The elements a drawing is made of, by the exact (case-sensitive) name SVG
 * gives them. Anything else goes, and so does every element outside the SVG
 * namespace: a Fritzing part's SVG is the file's own, and an XHTML `form`,
 * `meta` or `img` in it would be a live one in the app's page
 * (project-review-fixes-2026-12-26.md). Not listed on purpose: `script`,
 * `style`, `foreignObject`, and the animations (they can write the attributes
 * cleaned below).
 */
const DRAWING_ELEMENTS = new Set([
    'svg', 'g', 'defs', 'symbol', 'use', 'switch', 'view', 'a', 'title', 'desc',
    'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'image',
    'text', 'tspan', 'textPath', 'tref',
    'linearGradient', 'radialGradient', 'stop', 'pattern', 'marker', 'clipPath', 'mask',
    'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix',
    'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight', 'feDropShadow', 'feFlood', 'feFuncA',
    'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur', 'feImage', 'feMerge', 'feMergeNode', 'feMorphology',
    'feOffset', 'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence',
]);

/** Attributes no drawing has: they send, load or navigate on an HTML element. */
const FORBIDDEN_ATTRIBUTES = new Set(['srcset', 'action', 'formaction', 'http-equiv', 'srcdoc', 'ping', 'background', 'poster', 'data']);

/**
 * What a `style` attribute may say: how a shape or a text is painted. An SVG in
 * the page is a box like any other, so `position`, `inset`, `transform`,
 * `z-index` and the rest of the layout properties would lay it over the app.
 */
const PAINT_PROPERTIES = new Set([
    'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin',
    'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'color', 'opacity', 'paint-order', 'vector-effect',
    'stop-color', 'stop-opacity', 'flood-color', 'flood-opacity', 'lighting-color', 'solid-color', 'solid-opacity',
    'marker', 'marker-start', 'marker-mid', 'marker-end', 'clip-path', 'clip-rule', 'mask', 'mask-type', 'filter',
    'mix-blend-mode', 'isolation', 'color-interpolation', 'color-interpolation-filters', 'color-rendering',
    'shape-rendering', 'text-rendering', 'image-rendering', 'display', 'visibility', 'overflow', 'cursor', 'pointer-events',
    'font', 'font-family', 'font-size', 'font-size-adjust', 'font-stretch', 'font-style', 'font-variant', 'font-weight',
    'font-kerning', 'font-feature-settings', 'font-variation-settings', 'font-variant-ligatures', 'font-variant-caps',
    'font-variant-numeric', 'font-variant-east-asian', 'letter-spacing', 'word-spacing', 'line-height', 'kerning', 'text-anchor', 'text-align',
    'text-decoration', 'text-decoration-line', 'text-decoration-style', 'text-decoration-color', 'text-indent',
    'text-transform', 'white-space', 'writing-mode', 'direction', 'unicode-bidi', 'text-orientation',
    'glyph-orientation-vertical', 'glyph-orientation-horizontal', 'dominant-baseline', 'alignment-baseline', 'baseline-shift',
]);

/**
 * The declarations of `style` that paint. Split at every `;`, so a piece starts
 * wherever a declaration of the browser's can start; a piece that does not begin
 * with a plain allowed property name (a comment in front, an escape) goes.
 */
const paintOnly = (style: string): string =>
    style.split(';')
        .filter((part) => PAINT_PROPERTIES.has(/^\s*([a-z-]+)\s*:[^{}]*$/i.exec(part)?.[1].toLowerCase() ?? ''))
        .map((part) => part.trim())
        .join(';');

/**
 * Attributes that name a resource, by local name: `xlink:href` is `href` in
 * the XLink namespace whatever prefix the markup gave it, and `x:href` with
 * `xmlns:x` bound to XLink is the same attribute (SC-69).
 */
const URL_ATTRIBUTES = new Set(['href', 'src']);

/** What a link may point at: this document, this app, or a web page. */
const SAFE_LINK_URL = /^(#|\/|https?:\/\/)/i;

/** CSS that can fetch: `url(...)` is read below; these are refused outright. */
const CSS_FETCHES = /\\|@import|image-set\(/i;
const CSS_URL = /url\(\s*(['"]?)\s*([^'")\s]*)/gi;

/**
 * True when `css` (a `style` attribute, a presentation attribute such as
 * `fill`, or a stylesheet) would fetch something `permitted` refuses. A CSS
 * escape (`u\72l(`) is refused rather than decoded, so a spelling this does
 * not know cannot slip past it.
 */
export const cssFetchesOutside = (css: string, permitted: (target: string) => boolean): boolean =>
    CSS_FETCHES.test(css) || Array.from(css.matchAll(CSS_URL)).some((match) => !permitted(match[2]));

const isInDocumentReference = (value: string) => value.trim().startsWith('#');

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

/**
 * Sanitized markup, ready for {@link replaceWithSvgMarkup}. It is XML: put it
 * into the page only with that function, never through `innerHTML`, whose
 * HTML parser reads `<?…>`, `<![CDATA[…]]>` and some element names (`img`,
 * `p`, `font`…) differently and would let them out of the SVG
 * (security-review-fixes-2026-10-07.md SC-69).
 */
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
 * Puts markup from {@link sanitizeSvgMarkup} into `target` as nodes: parsed as
 * the XML it is, inside the same namespaced wrapper, and imported, so the HTML
 * parser never reads it (SC-69). Anything that does not parse leaves `target`
 * empty.
 */
export function replaceWithSvgMarkup(target: Element, markup: string): void {
    if (!markup) {
        target.replaceChildren();
        return;
    }
    const doc = new DOMParser().parseFromString(`${WRAPPER_OPEN}${markup}</svg>`, 'image/svg+xml');
    if (doc.querySelector('parsererror')) {
        target.replaceChildren();
        return;
    }
    const owner = target.ownerDocument;
    target.replaceChildren(...Array.from(doc.documentElement.childNodes, (node) => owner.importNode(node, true)));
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
    // Elements, and the nodes that are neither elements nor text: processing
    // instructions, CDATA sections and comments carry nothing geometry needs,
    // and the first two read as something else to an HTML parser (SC-69).
    // Read here, not at load: the module is imported where there is no DOM.
    const shown = NodeFilter.SHOW_ELEMENT
        | NodeFilter.SHOW_PROCESSING_INSTRUCTION
        | NodeFilter.SHOW_CDATA_SECTION
        | NodeFilter.SHOW_COMMENT;
    const walker = doc.createTreeWalker(root, shown);
    const toRemove: Node[] = [];
    let current: Node | null = root;
    while (current) {
        if (current.nodeType !== Node.ELEMENT_NODE) {
            toRemove.push(current);
            current = walker.nextNode();
            continue;
        }
        const node = current as Element;
        if (node.namespaceURI !== SVG_NAMESPACE || !DRAWING_ELEMENTS.has(node.localName)) {
            toRemove.push(node);
        } else {
            const isLink = node.localName === 'a';
            for (const attr of Array.from(node.attributes)) {
                const name = attr.localName.toLowerCase();
                // `transform` on an `<svg>` moves the picture's own box, as the style property would.
                if (name.startsWith('on') || FORBIDDEN_ATTRIBUTES.has(name) || (name === 'transform' && node.localName === 'svg')) {
                    node.removeAttributeNode(attr);
                } else if (URL_ATTRIBUTES.has(name)) {
                    const value = attr.value.trim();
                    const allowed = isLink ? SAFE_LINK_URL.test(value) : isInDocumentReference(value);
                    if (!allowed) node.removeAttributeNode(attr);
                } else if (cssFetchesOutside(attr.value, isInDocumentReference)) {
                    node.removeAttributeNode(attr);
                } else if (name === 'style') {
                    const kept = paintOnly(attr.value);
                    if (kept) attr.value = kept;
                    else node.removeAttributeNode(attr);
                }
            }
        }
        current = walker.nextNode();
    }
    for (const node of toRemove) node.parentNode?.removeChild(node);
}
