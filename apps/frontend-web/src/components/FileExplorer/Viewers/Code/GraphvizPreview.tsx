import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2 } from 'lucide-react';
import { sanitizeSvgElement } from '../../../../utils/svgSanitize';

// Graphviz DOT rendering via @viz-js/viz (Graphviz compiled to WebAssembly).

interface GraphvizPreviewProps {
    value: string;
}

const GraphvizPreview: React.FC<GraphvizPreviewProps> = ({ value }) => {
    const { t } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);

        const timer = window.setTimeout(() => {
            void (async () => {
                try {
                    const { instance } = await import('@viz-js/viz');
                    const viz = await instance();
                    if (cancelled) return;
                    // The drawing goes into the app document itself, and
                    // Graphviz turns a node's URL attribute into an <a> with
                    // that href as written (javascript: included).
                    const svg = sanitizeSvgElement(viz.renderSVGElement(value));
                    svg.style.maxWidth = '100%';
                    svg.style.height = 'auto';
                    const container = containerRef.current;
                    if (container) {
                        container.innerHTML = '';
                        container.appendChild(svg);
                    }
                    setError(null);
                } catch (e) {
                    if (!cancelled) setError(e instanceof Error ? e.message : String(e));
                } finally {
                    if (!cancelled) setLoading(false);
                }
            })();
        }, 300); // debounce while typing in split view

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [value]);

    return (
        // The pane around the drawing is chrome and follows the theme. What
        // Graphviz hands back is a page of its own: its SVG renderer writes the
        // graph's background polygon into the document (white, its default
        // `bgcolor`), and every stroke and label in it is the layout engine's
        // choice, i.e. content this viewer must not re-tint. So the SVG stays
        // exactly as rendered and `--viewer-canvas` is only the mat it sits on.
        <div style={{ height: '100%', overflow: 'auto', background: 'var(--viewer-canvas)', position: 'relative' }}>
            {loading && (
                // A LIGHT wash, deliberately not `--overlay-scrim` and not
                // `.status-pane--filled`: this covers the white SVG above while
                // the next layout runs, and a scrim that darkens to near-black
                // in the dark theme would blank the drawing out rather than dim
                // it. No token names "a wash over somebody else's paper" - the
                // `--on-media-*` family is the opposite case, light ink on a
                // darkening plate - so the value is written out here.
                <div className="status-pane status-pane--overlay vw-paper-dim" style={{ zIndex: 1 }}>
                    <Loader2 size={24} className="animate-spin" />
                </div>
            )}
            {error ? (
                <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded status-pane--error">
                    <AlertCircle size={28} />
                    <span style={{ fontSize: 'var(--text-3)', whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)' }}>
                        {t('preview.graphviz.renderError', 'DOT のレンダリングに失敗しました')}: {error}
                    </span>
                </div>
            ) : (
                <div ref={containerRef} style={{ display: 'flex', justifyContent: 'center', padding: 'var(--space-8)', minHeight: '100%', boxSizing: 'border-box', alignItems: 'flex-start' }} />
            )}
        </div>
    );
};

export default GraphvizPreview;
