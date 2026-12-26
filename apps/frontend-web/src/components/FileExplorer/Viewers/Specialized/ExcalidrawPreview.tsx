import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Excalidraw } from '@excalidraw/excalidraw';
import '../../../../vendor/excalidraw.css';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { sanitizeExcalidrawScene, type ExcalidrawScene } from './excalidrawScene';
import styles from './ExcalidrawPreview.module.css';
import { useContentUrl } from '../Common/ShareContext';

// Read-only viewer for .excalidraw scene files, rendered with the official
// component. Fonts are vendored under public/libs/excalidraw/ so nothing is
// pulled from a CDN at runtime.

declare global {
    interface Window {
        EXCALIDRAW_ASSET_PATH?: string;
    }
}
if (typeof window !== 'undefined') {
    window.EXCALIDRAW_ASSET_PATH = '/libs/excalidraw/';
}

interface ExcalidrawPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const ExcalidrawPreview: React.FC<ExcalidrawPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [scene, setScene] = useState<ExcalidrawScene | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        setLoading(true);
        setError(null);
        setScene(null);

        (async () => {
            try {
                const res = await apiFetch(contentUrl, { signal });
                const parsed = await res.json();
                if (signal.aborted) return;
                if (!parsed || !Array.isArray(parsed.elements)) {
                    throw new Error(t('preview.excalidraw.invalid'));
                }
                // What the file may bring to the component is decided here, not by
                // it (excalidrawScene.ts).
                setScene({ appState: parsed.appState, ...sanitizeExcalidrawScene(parsed) });
            } catch (e) {
                if (!signal.aborted) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!signal.aborted) setLoading(false);
            }
        })();

        return () => controller.abort();
    }, [t, contentUrl]);

    if (loading) {
        return (
            <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>
        );
    }

    if (error || !scene) {
        return (
            <StatusPane tone="error">{error || t('preview.excalidraw.parseError')}</StatusPane>
        );
    }

    return (
        <div className={styles.canvasFrame} title={filename}>
            <Excalidraw
                initialData={{
                    elements: (scene.elements || []) as never[],
                    appState: {
                        ...(scene.appState || {}),
                        collaborators: undefined,
                    } as never,
                    files: (scene.files || {}) as never,
                    scrollToContent: true,
                }}
                viewModeEnabled
                // The same refusal on the component's side, for an embeddable
                // that gets in some other way (SD-83).
                validateEmbeddable={false}
                theme="dark"
            />
        </div>
    );
};

export default ExcalidrawPreview;
