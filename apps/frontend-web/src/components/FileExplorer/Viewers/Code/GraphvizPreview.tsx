import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2 } from 'lucide-react';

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
                    const svg = viz.renderSVGElement(value);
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
        <div style={{ height: '100%', overflow: 'auto', background: '#fff', position: 'relative' }}>
            {loading && (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#888', background: 'rgba(255,255,255,0.7)', zIndex: 1 }}>
                    <Loader2 size={24} className="animate-spin" />
                </div>
            )}
            {error ? (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', color: '#c00', padding: '24px', textAlign: 'center' }}>
                    <AlertCircle size={28} />
                    <span style={{ fontSize: '13px', whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)' }}>
                        {t('preview.graphviz.renderError', 'DOT のレンダリングに失敗しました')}: {error}
                    </span>
                </div>
            ) : (
                <div ref={containerRef} style={{ display: 'flex', justifyContent: 'center', padding: '24px', minHeight: '100%', boxSizing: 'border-box', alignItems: 'flex-start' }} />
            )}
        </div>
    );
};

export default GraphvizPreview;
