import React, { useEffect, useRef, useMemo } from 'react';
import '../../../../vendor/katex.css';
import renderMathInElement from 'katex/dist/contrib/auto-render.mjs';
import { LATEX_MATH_DELIMITERS, latexToHtml } from './latexToHtml';
import { sanitizeLatexHtml } from './latexSanitize';
import styles from './LatexPreview.module.css';

interface LatexPreviewProps {
    value: string;
}

const LatexPreview: React.FC<LatexPreviewProps> = ({ value }) => {
    const containerRef = useRef<HTMLDivElement>(null);

    const renderedHtml = useMemo(() => sanitizeLatexHtml(latexToHtml(value)), [value]);

    useEffect(() => {
        if (containerRef.current) {
            containerRef.current.innerHTML = renderedHtml;
            (renderMathInElement as any)(containerRef.current, {
                delimiters: LATEX_MATH_DELIMITERS,
                throwOnError: false
            });
        }
    }, [renderedHtml]);

    // We are the ones typesetting this document, so the page is a light theme
    // island rather than a second hand-written palette: `data-theme="light"`
    // makes every token inside - the paper and ink of `.vw-paper`, and the
    // rules and fills in the markup latexToHtml generates - resolve to its light
    // value. A LaTeX source is a white page with dark ink whatever the app
    // chrome around it is doing.
    return (
        <div className={`vw-paper vw-scroll ${styles.page}`} data-theme="light">
            <div
                ref={containerRef}
                className={styles.documentBody}
            />
        </div>
    );
};

export default LatexPreview;
