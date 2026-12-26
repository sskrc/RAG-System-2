import createDOMPurify, { type Config, type DOMPurify as Purifier } from 'dompurify';

/**
 * What `latexToHtml` writes, cleaned before it goes into the app's own page
 * (LatexPreview). The converter builds its markup by replacing text, so this
 * holds it to the elements it is meant to write, whatever a document makes of
 * the replacements. Math is still text here: KaTeX typesets it in the page
 * afterwards.
 */
const OPTIONS: Config = {
    ALLOWED_TAGS: ['h2', 'h3', 'h4', 'strong', 'em', 'code', 'a', 'ul', 'ol', 'li', 'div', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
    ALLOWED_ATTR: ['href', 'target', 'rel', 'style'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
};

/** The properties of the styles the converter writes (table rules, the figure box, the caption): none places a box on the page. */
const STYLE_PROPERTIES = new Set([
    'border', 'border-collapse', 'border-radius', 'width', 'margin', 'padding', 'background', 'color', 'font-style',
]);

const ownStyle = (style: string): boolean => {
    if (/[\\({]/.test(style.replace(/var\(--[a-z-]+\)/g, ''))) return false;
    return style.split(';').every((part) => part.trim() === '' || STYLE_PROPERTIES.has(part.split(':')[0].trim().toLowerCase()));
};

let purifier: Purifier | null = null;

const latexPurifier = (): Purifier => {
    if (purifier) return purifier;
    // Its own instance, so the hook does not apply to other callers.
    const instance = createDOMPurify(window);
    instance.addHook('uponSanitizeAttribute', (node, data) => {
        if (data.attrName === 'style' && (node.localName === 'a' || !ownStyle(data.attrValue))) data.keepAttr = false;
    });
    purifier = instance;
    return instance;
};

export const sanitizeLatexHtml = (html: string): string => latexPurifier().sanitize(html, OPTIONS) as string;
