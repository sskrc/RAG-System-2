/**
 * What the user changed on the canvas, put back into the page the model wrote
 * (design-workspace-2026-11-23.md D6, D7). The canvas shows a copy without the
 * page's scripts, so the copy is never what is kept: each change is made again
 * on the page itself, found by the same selector and checked against the words
 * it had, and the page keeps everything the copy left out.
 */

/** Words of one element changed on the canvas. */
export interface TextEdit {
    selector: string;
    before: string;
    after: string;
}

/** A value of the page's own CSS variables, set with the tweak controls. */
export type TweakValues = Record<string, string>;

const TWEAKS_STYLE = 'data-design-tweaks';

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');

const serialize = (doc: Document) => `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;

/** The page with the edits made, and the ones that could not be (the page has no such element, or it says something else now). */
export const withTextEdits = (html: string, edits: readonly TextEdit[]): { html: string; missed: TextEdit[] } => {
    const doc = parse(html);
    const missed: TextEdit[] = [];
    for (const edit of edits) {
        let element: Element | null = null;
        try {
            element = doc.querySelector(edit.selector);
        } catch {
            element = null;
        }
        if (!element || element.children.length > 0 || (element.textContent ?? '').trim() !== edit.before.trim()) {
            missed.push(edit);
            continue;
        }
        element.textContent = edit.after;
    }
    return { html: serialize(doc), missed };
};

/** The page with the variables set: one rule at the end of its head, which the next time is replaced, not added to. */
export const withTweaks = (html: string, values: TweakValues): string => {
    const doc = parse(html);
    doc.head.querySelectorAll(`style[${TWEAKS_STYLE}]`).forEach((style) => style.remove());
    const declarations = Object.entries(values)
        .filter(([name, value]) => /^--[a-zA-Z0-9_-]+$/.test(name) && !/[;{}<>]/.test(value))
        .map(([name, value]) => `${name}: ${value};`);
    if (declarations.length > 0) {
        const style = doc.createElement('style');
        style.setAttribute(TWEAKS_STYLE, '');
        style.textContent = `:root { ${declarations.join(' ')} }`;
        doc.head.appendChild(style);
    }
    return serialize(doc);
};

/**
 * The page with everything changed on the canvas and not kept yet: what every
 * way out of the design area writes (feature-gaps-2026-12-28.md). The page as
 * it is while nothing changed: not even written out again.
 */
export const withChanges = (html: string, edits: readonly TextEdit[], tweaks: TweakValues): { html: string; missed: TextEdit[] } => {
    const edited = edits.length > 0 ? withTextEdits(html, edits) : { html, missed: [] };
    return Object.keys(tweaks).length > 0 ? { ...edited, html: withTweaks(edited.html, tweaks) } : edited;
};

/** One control the page declares for its variables (`<script type="application/json" id="design-tweaks">`). */
export type TweakControl =
    | { name: string; label: string; kind: 'range'; min: number; max: number; step: number; unit: string }
    | { name: string; label: string; kind: 'choice'; options: string[] };

const MAX_CONTROLS = 12;

/** The page's declared controls, those that make sense; none when it declares none. */
export const tweakControlsOf = (html: string): TweakControl[] => {
    const text = parse(html).getElementById('design-tweaks')?.textContent;
    if (!text) return [];
    let declared: unknown;
    try {
        declared = JSON.parse(text);
    } catch {
        return [];
    }
    if (!Array.isArray(declared)) return [];
    const controls: TweakControl[] = [];
    for (const item of declared.slice(0, MAX_CONTROLS)) {
        if (!item || typeof item !== 'object') continue;
        const { var: name, label, type, min, max, step, unit, options } = item as Record<string, unknown>;
        if (typeof name !== 'string' || !/^--[a-zA-Z0-9_-]+$/.test(name)) continue;
        const shown = typeof label === 'string' && label.trim() ? label.trim().slice(0, 40) : name;
        if (type === 'range' && typeof min === 'number' && typeof max === 'number' && max > min) {
            const stepOf = typeof step === 'number' && step > 0 ? step : (max - min) / 20;
            controls.push({ name, label: shown, kind: 'range', min, max, step: stepOf, unit: typeof unit === 'string' && /^[a-z%]{0,4}$/.test(unit) ? unit : '' });
        } else if ((type === 'color' || type === 'choice') && Array.isArray(options)) {
            const values = options.filter((option): option is string => typeof option === 'string' && option.length <= 60 && !/[;{}<>]/.test(option)).slice(0, 8);
            if (values.length >= 2) controls.push({ name, label: shown, kind: 'choice', options: values });
        }
    }
    return controls;
};
