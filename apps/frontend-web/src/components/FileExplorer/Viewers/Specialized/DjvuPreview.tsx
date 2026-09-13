import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2 } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';

// DjVu document viewer backed by djvujs (https://djvu.js.org), vendored under
// public/libs/djvu/ (djvu.js = decoding library, djvu_viewer.js = viewer UI).

interface DjvuPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
}

interface DjvuViewerInstance {
    render: (element: HTMLElement) => void;
    loadDocument: (buffer: ArrayBuffer, name?: string) => Promise<void>;
    configure?: (config: Record<string, unknown>) => DjvuViewerInstance;
}

interface DjvuGlobal {
    Viewer: new () => DjvuViewerInstance;
}

let djvuScriptsPromise: Promise<DjvuGlobal> | null = null;

const loadScript = (src: string) => new Promise<void>((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
        if (existing.getAttribute('data-loaded') === 'true') { resolve(); return; }
        existing.addEventListener('load', () => resolve());
        existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)));
        return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.addEventListener('load', () => { script.setAttribute('data-loaded', 'true'); resolve(); });
    script.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)));
    document.head.appendChild(script);
});

const loadDjvu = (): Promise<DjvuGlobal> => {
    if (!djvuScriptsPromise) {
        djvuScriptsPromise = (async () => {
            await loadScript('/libs/djvu/djvu.js');
            await loadScript('/libs/djvu/djvu_viewer.js');
            const djvu = (window as unknown as { DjVu?: DjvuGlobal }).DjVu;
            if (!djvu?.Viewer) throw new Error('DjVu viewer failed to initialize');
            return djvu;
        })();
        djvuScriptsPromise.catch(() => { djvuScriptsPromise = null; });
    }
    return djvuScriptsPromise;
};

const DjvuPreview: React.FC<DjvuPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    // Reset the load/error state during render when the document source changes,
    // so the loading overlay shows before the effect below starts fetching it
    // (render-time reset, no extra effect commit).
    const [prevSource, setPrevSource] = useState({ fileUuid, shareToken, filename });
    if (prevSource.fileUuid !== fileUuid || prevSource.shareToken !== shareToken || prevSource.filename !== filename) {
        setPrevSource({ fileUuid, shareToken, filename });
        setLoading(true);
        setError(null);
    }

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        let cancelled = false;

        (async () => {
            try {
                const [djvu, res] = await Promise.all([
                    loadDjvu(),
                    apiFetch(buildContentUrl(fileUuid, shareToken)),
                ]);
                const buffer = await res.arrayBuffer();
                if (cancelled) return;

                container.innerHTML = '';
                const viewer = new djvu.Viewer();
                viewer.configure?.({ uiOptions: { hideFullPageSwitch: true } });
                viewer.render(container);
                await viewer.loadDocument(buffer, filename);
                if (cancelled) return;
                setLoading(false);
            } catch (e) {
                if (!cancelled) {
                    setError(e instanceof Error ? e.message : String(e));
                    setLoading(false);
                }
            }
        })();

        return () => {
            cancelled = true;
            container.innerHTML = '';
        };
    }, [fileUuid, shareToken, filename]);

    return (
        <div style={{ width: '100%', height: '100%', position: 'relative', background: '#1e1e2e' }}>
            <div ref={containerRef} style={{ position: 'absolute', inset: 0 }} />
            {loading && !error && (
                <div className="viewer-status viewer-status--overlay">
                    <Loader2 size={24} className="animate-spin" />
                    <span>{t('preview.loadingPreview')}</span>
                </div>
            )}
            {error && (
                <div className="viewer-status viewer-status--overlay viewer-status--stacked viewer-status--padded">
                    <AlertCircle size={32} />
                    <span>{error}</span>
                </div>
            )}
        </div>
    );
};

export default DjvuPreview;
