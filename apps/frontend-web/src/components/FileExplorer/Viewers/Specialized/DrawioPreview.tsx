import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient, apiUrl, routes } from '../../../../lib/api';
import { useTranslation } from 'react-i18next';
import { externalServiceOrigin, useExternalService } from '../../../../config';
import ExternalServiceUnavailable from '../../../common/ExternalServiceUnavailable';
import StatusPane from '../../../common/StatusPane';
import styles from './DrawioPreview.module.css';
import { useContentUrl } from '../Common/ShareContext';

interface DrawioPreviewProps {
    fileUuid: string;
    filename: string;
    readOnly?: boolean;
    shareToken?: string;
}

/**
 * A diagram in the diagrams.net editor. The editor sends every edit as an
 * `autosave` (it has no "changed" event), which is written at once, so the
 * preview has no save of its own to offer.
 */
const DrawioPreview: React.FC<DrawioPreviewProps> = ({ fileUuid, filename, readOnly, shareToken }) => {
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const { t, i18n } = useTranslation();
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    // The editor itself is hosted elsewhere (diagrams.net by default), so on a
    // closed network there is nothing to embed. Say so rather than showing an
    // iframe that never loads.
    const service = useExternalService('drawio');
    const editorUrl = service.available ? service.url : null;
    const editorOrigin = useMemo(
        () => (editorUrl ? externalServiceOrigin(editorUrl) : null),
        [editorUrl]
    );

    const iframeSrc = useMemo(() => {
        if (!editorUrl) return null;
        const params = new URLSearchParams({
            embed: '1',
            proto: 'json',
            spin: '1',
            lang: i18n.language === 'ja' ? 'ja' : 'en',
        });
        if (readOnly) {
            params.set('saveAndExit', '0');
            params.set('noSaveBtn', '1');
            params.set('noExitBtn', '1');
        }
        return `${editorUrl}${editorUrl.includes('?') ? '&' : '?'}${params.toString()}`;
    }, [editorUrl, i18n.language, readOnly]);

    useEffect(() => {
        if (!editorOrigin) return;

        // diagrams.net integration via postMessage
        const handleMessage = async (evt: MessageEvent) => {
            if (evt.origin !== editorOrigin) return;
            // This frame's editor, not another window of the same origin (a second
            // draw.io frame's autosave would overwrite this file;
            // github-issues-2-13-2026-11-24.md A9).
            if (evt.source !== iframeRef.current?.contentWindow) return;

            try {
                const data = JSON.parse(evt.data);

                if (data.event === 'init') {
                    // Editor is ready, load the file content
                    await loadFileContent();
                } else if (data.event === 'save' && !readOnly) {
                    // User clicked save
                    await saveFileContent(data.xml);
                } else if (data.event === 'autosave' && !readOnly) {
                    await saveFileContent(data.xml);
                }
            } catch (err) {
                console.error('Error handling draw.io message:', err);
            }
        };

        // The editor asks for the file; the read ends with this listener.
        const controller = new AbortController();
        const { signal } = controller;
        const loadFileContent = async () => {
            try {
                const response = await apiClient.get(contentUrl, { responseType: 'text', signal });
                if (signal.aborted) return;
                const xml = response.data;

                if (iframeRef.current?.contentWindow) {
                    iframeRef.current.contentWindow.postMessage(JSON.stringify({
                        action: 'load',
                        xml: xml,
                        autosave: readOnly ? 0 : 1 // Disable autosave in read-only mode
                    }), editorOrigin);
                }
                setIsLoading(false);
            } catch (err) {
                if (signal.aborted) return;
                console.error('Failed to load draw.io content:', err);
                setError(t('preview.specialized.drawioLoadFailed'));
                setIsLoading(false);
            }
        };

        const saveFileContent = async (xml: string) => {
            try {
                // We use the standard file update endpoint (matches FileExplorer.tsx)
                // Write path: the registry passes readOnly={isShareMode}, so a share
                // visitor never reaches save().
                await apiClient.put(apiUrl(routes.file, { uuid: fileUuid }), { content: xml });
            } catch (err) {
                console.error('Failed to save draw.io content:', err);
            }
        };

        window.addEventListener('message', handleMessage);
        return () => {
            window.removeEventListener('message', handleMessage);
            controller.abort();
        };
    }, [fileUuid, i18n.language, readOnly, editorOrigin, t, contentUrl]);

    if (service.isLoading) return null;

    if (!service.available) {
        return <ExternalServiceUnavailable service="drawio" state={service} />;
    }

    if (error) {
        // The failure is the application reporting that it could not load the
        // file, not part of the diagram, so it is the app's shared error panel
        // and follows the theme.
        return <StatusPane tone="error">{error}</StatusPane>;
    }

    return (
        // The editor embedded below is a white canvas in its own light chrome,
        // and the app does not repaint somebody else's document. So the wrapper
        // is a theme island rather than a second hand-written palette:
        // `data-theme="light"` makes every token below it resolve to its light
        // value, which is what the hand-written #fff was reaching for, and the
        // wash and the text over it then agree with the page they cover.
        <div
            className={`vw-paper ${styles.editorHost}`}
            data-theme="light"
        >
            {isLoading && (
                // A wash over the editor's own white page, so `.vw-paper-dim`
                // (`--paper-scrim`) and not `--overlay-scrim`, which would black
                // the page out. `.status-pane--overlay` is the shared shape for
                // covering a pane that has already rendered; the z-index orders
                // it against the frame below and nothing else, so it stays
                // inline rather than becoming a token.
                <div className={`status-pane status-pane--overlay vw-paper-dim ${styles.loadingOverlay}`}>
                    {t('preview.specialized.drawioLoading')}
                </div>
            )}
            {iframeSrc && (
                <iframe
                    ref={iframeRef}
                    src={iframeSrc}
                    className="vw-paper-frame vw-paper-frame--fill"
                    title={filename}
                    // The editor talks to us over postMessage, which works under
                    // sandbox as long as scripts run and it keeps its origin
                    // (`evt.origin` above is what we check). Downloads and modals
                    // cover its Export dialogs.
                    sandbox="allow-scripts allow-same-origin allow-popups allow-forms allow-downloads allow-modals"
                    referrerPolicy="no-referrer"
                />
            )}
        </div>
    );
};

export default DrawioPreview;
