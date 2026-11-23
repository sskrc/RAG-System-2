import React, { useEffect, useMemo, useRef, useState } from 'react';
import { staticDesignDocument } from './designSanitize';
import { describeTarget, type DesignTarget } from './designTarget';
import type { TextEdit, TweakValues } from './designEdits';
import { pageSizeOf } from './designPaper';
import { useTheme } from '../../theme/ThemeContext';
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
    /** Whether the design is drawn as paper (its own size, not a screen's width): told on each load. */
    onPaper?: (paper: boolean) => void;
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
const PAPER_STYLE_ID = 'design-canvas-paper';
/** The desk's margin around a paper, in the design's pixels. */
const DESK_GAP = 32;

/**
 * The paper look in the frame, for a design whose sheets carry
 * `data-design-page` (design-canvas-paper-and-preview-2026-11-23.md P1): the
 * page's own background is the desk, and each sheet sits on it with a shadow.
 * On screen only: what is printed is the page as it wrote itself. A sheet
 * that sets no background is white (`:where` gives way to any rule of the
 * page's).
 */
const paperStyle = (desk: string | null) => `
@media screen {
  html, body { overflow: hidden !important; }
${desk === null ? '' : `  html, body { background: ${desk} !important; }
  body { margin: 0 !important; padding: ${DESK_GAP}px 0 !important; }
  [data-design-page] { margin: 0 auto ${DESK_GAP}px !important; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18), 0 10px 30px rgba(0, 0, 0, 0.16) !important; }
  :where([data-design-page]) { background-color: #fff; }
`}}
`;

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
const DesignCanvas: React.FC<DesignCanvasProps> = ({ html, title, viewport, mode, onPick, marked = [], onEdit, onNotEditable, tweaks, variables, onVariables, printRequest = 0, onPaper }) => {
    const srcDoc = useMemo(() => staticDesignDocument(html), [html]);
    const box = useRef<HTMLDivElement>(null);
    const frame = useRef<HTMLIFrameElement>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    // Counted each time the frame has a new document, so the marks are put in it again.
    const [loads, setLoads] = useState(0);
    // Paper: sheets marked `data-design-page` (the widest one's width, measured on
    // load), or a whole page made for the paper its `@page` names. Either is laid out
    // at the paper's width, whatever screen is chosen.
    const sheet = useMemo(() => pageSizeOf(html), [html]);
    const { theme } = useTheme();
    const [pagesWidth, setPagesWidth] = useState<number | null>(null);
    const paper = pagesWidth ? 'pages' : sheet ? 'sheet' : null;
    // On paper the frame is as tall as what it holds and the stage scrolls, so the
    // scrollbar is the stage's, at its edge, not the frame's beside the sheet
    // (design-direction-removal-and-canvas-scroll-2026-11-23.md R2).
    const [contentHeight, setContentHeight] = useState<number | null>(null);
    const width = pagesWidth ? pagesWidth + 2 * DESK_GAP : sheet ? sheet.width : VIEWPORT_WIDTHS[viewport];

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

    // The design keeps its width and is scaled down to fit; never up. A whole page on
    // paper keeps the desk's margin around it, and its top edge shows.
    const gutter = paper === 'sheet' ? DESK_GAP : 0;
    const scale = size.width > 0 ? Math.min(1, Math.max(0.05, (size.width - 2 * gutter) / width)) : 1;
    const left = Math.max(0, (size.width - width * scale) / 2);
    const height = paper && contentHeight ? contentHeight : size.height > 0 ? Math.max(0, size.height - gutter) / scale : 800;

    /** A new document in the frame: its sheets are looked for (and measured). */
    const onFrameLoad = () => {
        setLoads((count) => count + 1);
        const doc = frame.current?.contentDocument;
        const pages = doc ? Array.from(doc.querySelectorAll('[data-design-page]')) : [];
        const widest = Math.max(0, ...pages.map((page) => page.getBoundingClientRect().width));
        setPagesWidth(widest > 0 ? Math.ceil(widest) : null);
        onPaper?.(widest > 0 || sheet !== null);
    };

    // The sheets on the desk. The desk is the stage's own colour (the app's tokens do
    // not reach the frame), so it is written again when the theme changes.
    useEffect(() => {
        const doc = frame.current?.contentDocument;
        if (!doc?.head || !box.current || !paper) return;
        // A whole page on paper keeps its own background; only the frame's scrolling goes.
        const text = paperStyle(paper === 'pages' ? getComputedStyle(box.current).backgroundColor : null);
        let style = doc.getElementById(PAPER_STYLE_ID);
        if (!style) {
            style = doc.createElement('style');
            style.id = PAPER_STYLE_ID;
            doc.head.appendChild(style);
        }
        if (style.textContent !== text) style.textContent = text;
    }, [loads, paper, theme]);

    // How tall the paper is, again whenever it changes (typing over words, the tweaks).
    // The observer is the app's: the frame runs no script.
    useEffect(() => {
        const doc = frame.current?.contentDocument;
        const body = doc?.body;
        if (!body || !paper) return undefined;
        const observer = new ResizeObserver(() => {
            const style = doc.defaultView?.getComputedStyle(body);
            const margins = style ? (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0) : 0;
            const tall = body.getBoundingClientRect().height + margins;
            setContentHeight(Math.ceil(Math.max(tall, paper === 'sheet' && sheet ? sheet.height : 0)));
        });
        observer.observe(body);
        return () => observer.disconnect();
    }, [loads, paper, sheet]);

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
        <div ref={box} className={styles.stage} data-mode={mode} data-paper={paper ?? undefined}>
            <iframe
                ref={frame}
                title={title}
                // No `allow-scripts`: nothing of the page runs. `allow-same-origin` lets the canvas reach its
                // document; `allow-modals` lets the canvas print it (no script of the page can open one).
                sandbox="allow-same-origin allow-modals"
                srcDoc={srcDoc}
                onLoad={onFrameLoad}
                className={paper === 'sheet' ? `${styles.frame} ${styles.sheet}` : styles.frame}
                style={{ width: `${width}px`, height: `${height}px`, left: `${left}px`, top: `${gutter}px`, transform: `scale(${scale})` }}
            />
            {/* What the stage scrolls through: the paper as tall as it is drawn, and the desk's margin under it. */}
            {paper && contentHeight !== null && <div aria-hidden="true" className={styles.sizer} style={{ height: `${contentHeight * scale + 2 * gutter}px` }} />}
        </div>
    );
};

export default DesignCanvas;
