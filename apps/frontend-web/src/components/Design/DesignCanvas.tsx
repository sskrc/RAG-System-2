import React, { useEffect, useMemo, useRef, useState } from 'react';
import { staticDesignDocument } from './designSanitize';
import { describeTarget, type DesignTarget } from './designTarget';
import type { TextEdit, TweakValues } from './designEdits';
import styles from './DesignCanvas.module.css';

/** The widths the canvas lays a design out at. */
export const VIEWPORT_WIDTHS = { desktop: 1280, tablet: 834, mobile: 390 } as const;
export type Viewport = keyof typeof VIEWPORT_WIDTHS;

interface DesignCanvasProps {
    html: string;
    title: string;
    viewport: Viewport;
    /** `comment`: a click points at an element. `edit`: a click on an element of words lets them be typed over. */
    mode: 'view' | 'comment' | 'edit';
    onPick?: (target: DesignTarget) => void;
    /** The elements the pending comments point at, shown marked. */
    marked?: readonly string[];
    /** Words typed over on the canvas, once the element is left. */
    onEdit?: (edit: TextEdit) => void;
    /** An element clicked in `edit` that holds more than words: it is changed by a comment instead. */
    onNotEditable?: () => void;
    /** The page's variables, set with the tweak controls, drawn at once. */
    tweaks?: TweakValues;
    /** The variables whose values the page starts with are wanted (the tweak controls'). */
    variables?: readonly string[];
    onVariables?: (values: TweakValues) => void;
    /** Counted up to print the page (the browser's dialog, from which a PDF is saved). */
    printRequest?: number;
}

/** An element of the frame's document (its own realm's `Element`, so not `instanceof` ours). */
const elementOf = (node: EventTarget | null): Element | null => (
    node && (node as Node).nodeType === 1 ? node as Element : null
);

/**
 * The canvas's own marks inside the frame: what the pointer is over, and what a
 * comment points at. The app's tokens do not reach the design's document, so
 * their values are read here and written in.
 */
const canvasStyle = (from: Element): string => {
    const token = (name: string) => getComputedStyle(from).getPropertyValue(name).trim() || 'currentColor';
    return `
[data-design-hover] { outline: 2px solid ${token('--chat-x-accent-primary')} !important; outline-offset: 2px !important; cursor: crosshair !important; }
[data-design-marked] { outline: 2px dashed ${token('--chat-x-warning')} !important; outline-offset: 2px !important; }
[data-design-editing] { outline: 2px solid ${token('--chat-x-accent-primary')} !important; outline-offset: 2px !important; cursor: text !important; }
[data-design-edited] { outline: 1px dashed ${token('--chat-x-accent-primary')} !important; outline-offset: 2px !important; }
`;
};

/** An element whose content is words only, which the canvas can let the user type over. */
const wordsOnly = (element: Element) => element.namespaceURI === 'http://www.w3.org/1999/xhtml' && element.children.length === 0 && (element.textContent ?? '').trim().length > 0
    && element.localName !== 'html' && element.localName !== 'body' && element.localName !== 'style' && element.localName !== 'title';

/** Lets `element` be typed in: its words only where the browser can (no pasted markup). */
const makeEditable = (element: HTMLElement) => {
    try {
        element.contentEditable = 'plaintext-only';
    } catch {
        element.contentEditable = 'true';
    }
};
const CANVAS_STYLE_ID = 'design-canvas-marks';

/**
 * A design drawn without its scripts (designSanitize.ts), laid out at the
 * width of a desktop, a tablet or a phone and scaled to the space there is
 * (design-workspace-2026-11-23.md D4).
 *
 * The frame is a sandbox with `allow-same-origin` and nothing else: no script
 * of the page's runs, and the canvas reaches its document from here to mark
 * the element under the pointer and say which one was pointed at (D5). The
 * listeners are the app's, in the app's own realm: the page has none.
 */
const DesignCanvas: React.FC<DesignCanvasProps> = ({ html, title, viewport, mode, onPick, marked = [], onEdit, onNotEditable, tweaks, variables, onVariables, printRequest = 0 }) => {
    const srcDoc = useMemo(() => staticDesignDocument(html), [html]);
    const box = useRef<HTMLDivElement>(null);
    const frame = useRef<HTMLIFrameElement>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    // Counted each time the frame has a new document, so the marks are put in it again.
    const [loads, setLoads] = useState(0);
    const width = VIEWPORT_WIDTHS[viewport];

    useEffect(() => {
        const element = box.current;
        if (!element) return undefined;
        const observer = new ResizeObserver(([entry]) => {
            const { width: w, height: h } = entry.contentRect;
            setSize({ width: w, height: h });
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    // The design keeps its width and is scaled down to fit; never up.
    const scale = size.width > 0 ? Math.min(1, size.width / width) : 1;
    const height = size.height > 0 ? size.height / scale : 800;

    // Marks the pending comments' elements, and in comment mode the one under the pointer.
    useEffect(() => {
        const doc = frame.current?.contentDocument;
        if (!doc?.head) return undefined;
        if (!doc.getElementById(CANVAS_STYLE_ID)) {
            const style = doc.createElement('style');
            style.id = CANVAS_STYLE_ID;
            style.textContent = canvasStyle(box.current ?? document.documentElement);
            doc.head.appendChild(style);
        }
        doc.querySelectorAll('[data-design-marked]').forEach((element) => element.removeAttribute('data-design-marked'));
        for (const selector of marked) {
            try {
                doc.querySelector(selector)?.setAttribute('data-design-marked', '');
            } catch {
                // A selector the document no longer answers to (another version): nothing to mark.
            }
        }
        let hovered: Element | null = null;
        const unhover = () => {
            hovered?.removeAttribute('data-design-hover');
            hovered = null;
        };
        const onOver = (event: Event) => {
            const target = elementOf(event.target);
            if (mode === 'view' || !target || (mode === 'edit' && !wordsOnly(target))) return;
            unhover();
            hovered = target;
            hovered.setAttribute('data-design-hover', '');
        };
        // The element being typed in, and its words before.
        let editing: { element: HTMLElement; before: string } | null = null;
        const finishEditing = (keep: boolean) => {
            if (!editing) return;
            const { element, before } = editing;
            editing = null;
            element.removeEventListener('beforeinput', onBeforeInput);
            if (!keep) element.textContent = before;
            element.removeAttribute('contenteditable');
            element.removeAttribute('data-design-editing');
            const after = element.textContent ?? '';
            if (keep && after.trim() !== before.trim()) {
                element.setAttribute('data-design-edited', '');
                onEdit?.({ selector: describeTarget(element).selector, before, after });
            }
        };
        const onFocusOut = () => finishEditing(true);
        // A new line ends the typing (the element keeps one line of words); "Discard" gives all the words back.
        function onBeforeInput(event: InputEvent) {
            if (!editing || (event.inputType !== 'insertParagraph' && event.inputType !== 'insertLineBreak')) return;
            event.preventDefault();
            editing.element.blur();
        }
        const onClick = (event: MouseEvent) => {
            const target = elementOf(event.target);
            if (mode === 'edit') {
                event.preventDefault();
                if (!target || editing?.element === target) return;
                if (!wordsOnly(target)) {
                    onNotEditable?.();
                    return;
                }
                finishEditing(true);
                unhover();
                const element = target as HTMLElement;
                editing = { element, before: element.textContent ?? '' };
                makeEditable(element);
                element.addEventListener('beforeinput', onBeforeInput);
                element.setAttribute('data-design-editing', '');
                element.focus();
                return;
            }
            if (mode === 'comment') {
                event.preventDefault();
                event.stopPropagation();
                if (target && target !== doc.documentElement && target !== doc.body) {
                    unhover();
                    onPick?.(describeTarget(target));
                }
                return;
            }
            // A link of the page leads only within it (the copy keeps fragments alone): anything else stays put.
            const link = target?.closest('a');
            const href = link?.getAttribute('href') ?? '';
            if (link && !href.startsWith('#')) event.preventDefault();
        };
        doc.addEventListener('mouseover', onOver);
        doc.addEventListener('mouseleave', unhover);
        doc.addEventListener('click', onClick, true);
        doc.addEventListener('focusout', onFocusOut);
        // Forms cannot be sent from the sandbox; this keeps the page from trying.
        const onSubmit = (event: Event) => event.preventDefault();
        doc.addEventListener('submit', onSubmit, true);
        return () => {
            finishEditing(true);
            unhover();
            doc.removeEventListener('focusout', onFocusOut);
            doc.removeEventListener('mouseover', onOver);
            doc.removeEventListener('mouseleave', unhover);
            doc.removeEventListener('click', onClick, true);
            doc.removeEventListener('submit', onSubmit, true);
        };
    }, [loads, mode, marked, onPick, onEdit, onNotEditable]);

    // The tweak controls' values, on the page's root: the page's own rules read them.
    useEffect(() => {
        const root = frame.current?.contentDocument?.documentElement;
        if (!root) return undefined;
        const set = Object.entries(tweaks ?? {});
        for (const [name, value] of set) root.style.setProperty(name, value);
        return () => {
            for (const [name] of set) root.style.removeProperty(name);
        };
    }, [loads, tweaks]);

    // Print the page as it is drawn here (its own `@media print` rules apply): the browser's
    // dialog saves it as a PDF. Asked by a count, so the first draw prints nothing.
    const printed = useRef(printRequest);
    useEffect(() => {
        if (printRequest === printed.current) return;
        printed.current = printRequest;
        frame.current?.contentWindow?.print();
    }, [printRequest]);

    // The values the page starts with, for the controls.
    useEffect(() => {
        const doc = frame.current?.contentDocument;
        if (!doc?.documentElement || !variables?.length || !onVariables) return;
        const computed = doc.defaultView?.getComputedStyle(doc.documentElement);
        if (!computed) return;
        onVariables(Object.fromEntries(variables.map((name) => [name, computed.getPropertyValue(name).trim()])));
    }, [loads, variables, onVariables]);

    return (
        <div ref={box} className={styles.stage} data-mode={mode}>
            <iframe
                ref={frame}
                title={title}
                // No `allow-scripts`: nothing of the page runs. `allow-same-origin` lets the canvas reach its
                // document; `allow-modals` lets the canvas print it (no script of the page can open one).
                sandbox="allow-same-origin allow-modals"
                srcDoc={srcDoc}
                onLoad={() => setLoads((count) => count + 1)}
                className={styles.frame}
                style={{ width: `${width}px`, height: `${height}px`, transform: `scale(${scale})` }}
            />
        </div>
    );
};

export default DesignCanvas;
