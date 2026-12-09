/**
 * The paper a design is made for, from its `@page { size }`
 * (design-canvas-paper-and-preview-2026-11-23.md P1). The canvas lays such a
 * design out at the paper's width, on a desk, so where the paper ends shows.
 */

/** A paper's size in CSS pixels (96 to the inch). */
export interface PaperSize {
    width: number;
    height: number;
}

const PX_PER_MM = 96 / 25.4;

/** The named sizes of CSS Paged Media, portrait, in millimetres. */
const NAMED: Record<string, readonly [number, number]> = {
    a3: [297, 420],
    a4: [210, 297],
    a5: [148, 210],
    a6: [105, 148],
    b4: [250, 353],
    b5: [176, 250],
    'jis-b4': [257, 364],
    'jis-b5': [182, 257],
    letter: [215.9, 279.4],
    legal: [215.9, 355.6],
    ledger: [279.4, 431.8],
};

/** A length of `@page`'s `size` in pixels, or null. */
const lengthOf = (token: string): number | null => {
    const match = /^(\d+(?:\.\d+)?)(mm|cm|in|px|pt|q)$/.exec(token);
    if (!match) return null;
    const value = Number(match[1]);
    const unit = match[2];
    const px = unit === 'mm' ? value * PX_PER_MM
        : unit === 'cm' ? value * 10 * PX_PER_MM
            : unit === 'q' ? value * 0.25 * PX_PER_MM
                : unit === 'in' ? value * 96
                    : unit === 'pt' ? value * (96 / 72)
                        : value;
    return px > 0 ? px : null;
};

/** What a `size` value says: a named size, two lengths, or one (a square); `landscape` turns it. */
export const paperSizeOf = (value: string): PaperSize | null => {
    const tokens = value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0 || tokens.includes('auto')) return null;
    const landscape = tokens.includes('landscape');
    const rest = tokens.filter((token) => token !== 'landscape' && token !== 'portrait');
    let size: PaperSize | null = null;
    const named = rest.find((token) => NAMED[token]);
    if (named) {
        const [w, h] = NAMED[named];
        size = { width: w * PX_PER_MM, height: h * PX_PER_MM };
    } else {
        const lengths = rest.map(lengthOf);
        if (lengths.length === 1 && lengths[0]) size = { width: lengths[0], height: lengths[0] };
        else if (lengths.length === 2 && lengths[0] && lengths[1]) size = { width: lengths[0], height: lengths[1] };
    }
    if (!size) {
        // `landscape` alone turns the printer's own paper: no size to lay out at.
        return null;
    }
    const turned = landscape && size.height > size.width ? { width: size.height, height: size.width } : size;
    return { width: Math.round(turned.width), height: Math.round(turned.height) };
};

/** The paper of the first `@page` rule of `html` that names one, or null. */
export const pageSizeOf = (html: string): PaperSize | null => {
    const rules = html.matchAll(/@page\b[^{]*\{([^}]*)\}/gi);
    for (const rule of rules) {
        const size = /(?:^|[;{\s])size\s*:\s*([^;}!]+)/i.exec(rule[1]);
        if (!size) continue;
        const paper = paperSizeOf(size[1]);
        if (paper) return paper;
    }
    return null;
};

/**
 * The widest sheet (`data-design-page`) whose width is written on it (`style="width: 210mm"`), in pixels, or
 * null. The running design (DesignRun.tsx) cannot measure its sheets, as the canvas does (its frame is another
 * origin): it lays them out at this width (design-scripts-run-2026-12-09.md D3).
 */
export const sheetWidthOf = (html: string): number | null => {
    if (!/data-design-page/i.test(html)) return null;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const widths = Array.from(doc.querySelectorAll<HTMLElement>('[data-design-page]'))
        .map((sheet) => lengthOf(sheet.style.width.trim().toLowerCase()))
        .filter((width): width is number => width !== null);
    return widths.length > 0 ? Math.round(Math.max(...widths)) : null;
};
