import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, apiClient } from '../../../../lib/api';
import { useTranslation } from 'react-i18next';
import { buildContentUrl } from '../Common/fileUrls';
import { externalServiceOrigin, useExternalService } from '../../../../config';
import ExternalServiceUnavailable from '../../../common/ExternalServiceUnavailable';
import StatusPane from '../../../common/StatusPane';

interface DrawioPreviewProps {
    fileUuid: string;
    filename: string;
    onDirtyStateChange?: (dirty: boolean) => void;
    readOnly?: boolean;
    shareToken?: string;
    shareSubPath?: string;
}

const DrawioPreview: React.FC<DrawioPreviewProps> = ({ fileUuid, filename, onDirtyStateChange, readOnly, shareToken, shareSubPath }) => {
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

            try {
                const data = JSON.parse(evt.data);

                if (data.event === 'init') {
                    // Editor is ready, load the file content
                    await loadFileContent();
                } else if (data.event === 'save' && !readOnly) {
                    // User clicked save
                    await saveFileContent(data.xml);
                } else if (data.event === 'autosave' && !readOnly) {
                    // Handle autosave if enabled
                    await saveFileContent(data.xml);
                } else if (data.event === 'change') {
                    // Diagram was modified
                    onDirtyStateChange?.(true);
                }
            } catch (err) {
                console.error('Error handling draw.io message:', err);
            }
        };

        const loadFileContent = async () => {
            try {
                const response = await apiClient.get(buildContentUrl(fileUuid, shareToken), { responseType: 'text' });
                const xml = response.data;

                if (iframeRef.current?.contentWindow) {
                    iframeRef.current.contentWindow.postMessage(JSON.stringify({
                        action: 'load',
                        xml: xml,
                        autosave: readOnly ? 0 : 1 // Disable autosave in read-only mode
                    }), editorOrigin);
                }
                setIsLoading(false);
                onDirtyStateChange?.(false);
            } catch (err) {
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
                await apiClient.put(api.fs(`files/${fileUuid}`), { content: xml });
                console.log('Draw.io file saved successfully');
                onDirtyStateChange?.(false);
            } catch (err) {
                console.error('Failed to save draw.io content:', err);
            }
        };

        window.addEventListener('message', handleMessage);
        return () => window.removeEventListener('message', handleMessage);
    }, [fileUuid, i18n.language, shareToken, shareSubPath, readOnly, editorOrigin, onDirtyStateChange, t]);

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
            className="vw-paper"
            data-theme="light"
            style={{ width: '100%', height: '100%', position: 'relative' }}
        >
            {isLoading && (
                // A wash over the editor's own white page, so `.vw-paper-dim`
                // (`--paper-scrim`) and not `--overlay-scrim`, which would black
                // the page out. `.status-pane--overlay` is the shared shape for
                // covering a pane that has already rendered; the z-index orders
                // it against the frame below and nothing else, so it stays
                // inline rather than becoming a token.
                <div className="status-pane status-pane--overlay vw-paper-dim" style={{ zIndex: 10 }}>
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
