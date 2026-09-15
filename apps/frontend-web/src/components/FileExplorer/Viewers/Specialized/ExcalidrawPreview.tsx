import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Excalidraw } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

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
    shareSubPath?: string;
}

interface ExcalidrawScene {
    elements?: unknown[];
    appState?: Record<string, unknown>;
    files?: Record<string, unknown>;
}

const ExcalidrawPreview: React.FC<ExcalidrawPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [scene, setScene] = useState<ExcalidrawScene | null>(null);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setScene(null);

        (async () => {
            try {
                const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                const parsed = await res.json();
                if (cancelled) return;
                if (!parsed || !Array.isArray(parsed.elements)) {
                    throw new Error(t('preview.excalidraw.invalid', 'Excalidraw シーンではありません'));
                }
                setScene(parsed);
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken, t]);

    if (loading) {
        return (
            <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>
        );
    }

    if (error || !scene) {
        return (
            <StatusPane tone="error">{error || t('preview.excalidraw.parseError', 'シーンを読み込めませんでした')}</StatusPane>
        );
    }

    return (
        <div style={{ width: '100%', height: '100%' }} title={filename}>
            <Excalidraw
                initialData={{
                    elements: scene.elements as never[],
                    appState: {
                        ...(scene.appState || {}),
                        collaborators: undefined,
                    } as never,
                    files: (scene.files || {}) as never,
                    scrollToContent: true,
                }}
                viewModeEnabled
                theme="dark"
            />
        </div>
    );
};

export default ExcalidrawPreview;
