/**
 * What the canvas says of an element the user pointed at (a comment's target,
 * design-workspace-2026-11-23.md D5): the nearest mark the design gave it
 * (`data-design-id`), a CSS selector that finds it, and the start of its words.
 */
export interface DesignTarget {
    designId: string | null;
    selector: string;
    excerpt: string;
}

const EXCERPT_CHARS = 80;

const cssEscape = (value: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(value) : value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`));

/** One step of the path: the element by its id or mark when it has one, by its place among its kind otherwise. */
const stepOf = (element: Element): { step: string; anchored: boolean } => {
    const tag = element.localName;
    if (element.id) return { step: `#${cssEscape(element.id)}`, anchored: true };
    const mark = element.getAttribute('data-design-id');
    if (mark) return { step: `${tag}[data-design-id="${mark.replace(/["\\]/g, '\\$&')}"]`, anchored: true };
    const parent = element.parentElement;
    if (!parent) return { step: tag, anchored: false };
    const same = Array.from(parent.children).filter((child) => child.localName === tag);
    return { step: same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(element) + 1})` : tag, anchored: false };
};

export const describeTarget = (element: Element): DesignTarget => {
    const steps: string[] = [];
    let at: Element | null = element;
    while (at && at.localName !== 'body' && at.localName !== 'html') {
        const { step, anchored } = stepOf(at);
        steps.unshift(step);
        if (anchored) break;
        at = at.parentElement;
    }
    const marked = element.closest('[data-design-id]');
    const words = (element.textContent ?? '').replace(/\s+/g, ' ').trim();
    return {
        designId: marked?.getAttribute('data-design-id') ?? null,
        selector: steps.join(' > ') || 'body',
        excerpt: words.length > EXCERPT_CHARS ? `${words.slice(0, EXCERPT_CHARS)}…` : words,
    };
};
