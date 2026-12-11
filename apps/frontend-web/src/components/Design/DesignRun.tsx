import React, { useEffect, useMemo, useRef, useState } from 'react';
import SandboxFrame from '../../chat/ui/SandboxFrame';
import type { PageError } from '../../chat/ui/sandboxMessage';
import { useTheme } from '../../theme/ThemeContext';
import { VIEWPORT_WIDTHS, type Viewport } from './DesignCanvas';
import { pageSizeOf, sheetWidthOf } from './designPaper';
import styles from './DesignRun.module.css';

interface DesignRunProps {
    /** The design, its pictures put in (`useDesignPictures`). */
    html: string;
    title: string;
    /** The app's page the chat's frames are made of (`ChatHost.simulationPage`). */
    src: string;
    viewport: Viewport;
    onPageError?: (error: PageError) => void;
}

/** The desk's margin around a sheet, in the design's pixels (DesignCanvas's). */
const DESK_GAP = 32;
/** The desk the sheets lie on: the canvas's stage colour, which the frame cannot read (another origin). */
const DESK = { light: '#e6e6e9', dark: '#2c2c31' } as const;

/**
 * The sheets (`data-design-page`) laid on a desk, as the canvas lays them (DesignCanvas.tsx `paperStyle`), but in
 * the page itself: on screen only, and after the page's own rules.
 */
const deskStyle = (desk: string) => `<style data-design-desk>
@media screen {
  html, body { background: ${desk} !important; }
  body { margin: 0 !important; padding: ${DESK_GAP}px 0 !important; }
  [data-design-page] { margin: 0 auto ${DESK_GAP}px !important; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18), 0 10px 30px rgba(0, 0, 0, 0.16) !important; }
  :where([data-design-page]) { background-color: #fff; }
}
</style>`;

/**
 * A design running (design-scripts-run-2026-12-09.md D1–D3): its scripts run in the chat's two frames
 * (`SandboxFrame`: an opaque origin, a policy that loads only https scripts, styles, fonts and pictures and opens
 * no connection: html-external-scripts-2026-12-11.md), laid out at the width of a desktop, a tablet or
 * a phone, or of its paper, and scaled down to the space there is, as the canvas lays out the copy without scripts.
 * The frame is another origin, so nothing here reaches into it: the page scrolls itself, and its sheets are laid on
 * a desk by a style put after the page.
 */
const DesignRun: React.FC<DesignRunProps> = ({ html, title, src, viewport, onPageError }) => {
    const box = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    const { theme } = useTheme();
    const sheet = useMemo(() => pageSizeOf(html), [html]);
    const sheets = useMemo(() => sheetWidthOf(html), [html]);
    const page = useMemo(() => (/data-design-page/i.test(html) ? `${html}${deskStyle(DESK[theme])}` : html), [html, theme]);
    const width = sheets !== null ? sheets + 2 * DESK_GAP : sheet ? sheet.width : VIEWPORT_WIDTHS[viewport];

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
    const scale = size.width > 0 ? Math.min(1, Math.max(0.05, size.width / width)) : 1;
    const left = Math.max(0, (size.width - width * scale) / 2);
    const height = size.height > 0 ? size.height / scale : 800;

    return (
        <div ref={box} className={styles.stage}>
            <div className={styles.holder} style={{ width: `${width}px`, height: `${height}px`, left: `${left}px`, transform: `scale(${scale})` }}>
                <SandboxFrame src={src} html={page} title={title} className={styles.frame} onPageError={onPageError} />
            </div>
        </div>
    );
};

export default DesignRun;
