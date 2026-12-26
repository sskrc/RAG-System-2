import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import styles from './DjvuPreview.module.css';
import { useContentUrl } from '../Common/ShareContext';

// DjVu document viewer backed by djvujs (https://djvu.js.org), vendored under
// public/libs/djvu/ (djvu.js = decoding library, djvu_viewer.js = viewer UI).

interface DjvuPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

interface DjvuViewerInstance {
    render: (element: HTMLElement) => void;
    loadDocument: (buffer: ArrayBuffer, name?: string) => Promise<void>;
    configure?: (config: Record<string, unknown>) => DjvuViewerInstance;
    /** Unmounts the viewer's UI and ends its worker (djvu_viewer.js). */
    destroy?: () => void;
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
    // A script that failed is taken out: the next try finds none and loads it again,
    // instead of waiting on this one's events, which never come again
    // (github-issues-2-13-2026-11-24.md A16).
    script.addEventListener('error', () => { script.remove(); reject(new Error(`Failed to load ${src}`)); });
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
    const contentUrl = useContentUrl(fileUuid, { shareToken });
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

        const controller = new AbortController();
        const { signal } = controller;
        let viewer: DjvuViewerInstance | null = null;

        (async () => {
            try {
                const [djvu, res] = await Promise.all([
                    loadDjvu(),
                    apiFetch(contentUrl, { signal }),
                ]);
                const buffer = await res.arrayBuffer();
                if (signal.aborted) return;

                container.innerHTML = '';
                viewer = new djvu.Viewer();
                viewer.configure?.({ uiOptions: { hideFullPageSwitch: true } });
                viewer.render(container);
                await viewer.loadDocument(buffer, filename);
                if (signal.aborted) return;
                setLoading(false);
            } catch (e) {
                if (!signal.aborted) {
                    setError(e instanceof Error ? e.message : String(e));
                    setLoading(false);
                }
            }
        })();

        return () => {
            controller.abort();
            // The viewer's own end: its React root and its worker (`innerHTML` alone left both).
            viewer?.destroy?.();
            container.innerHTML = '';
        };
    }, [filename, contentUrl]);

    return (
        <div className={styles.viewerArea}>
            <div ref={containerRef} className={styles.viewerMount} />
            {loading && !error && (
                <StatusPane tone="loading" overlay>{t('preview.loadingPreview')}</StatusPane>
            )}
            {error && (
                <StatusPane tone="error" overlay>{error}</StatusPane>
            )}
        </div>
    );
};

export default DjvuPreview;
