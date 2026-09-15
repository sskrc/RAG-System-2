import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, apiClient } from '../../../../lib/api';
import { useTranslation } from 'react-i18next';
import { buildContentUrl } from '../Common/fileUrls';
import { externalServiceOrigin, useExternalService } from '../../../../config';
import ExternalServiceUnavailable from '../../../common/ExternalServiceUnavailable';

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
        return (
            <div style={{ padding: 'var(--space-10)', textAlign: 'center', color: 'var(--danger)' }}>
                <p>{error}</p>
            </div>
        );
    }

    return (
        <div style={{ width: '100%', height: '100%', background: '#fff', position: 'relative' }}>
            {isLoading && (
                <div style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: 'rgba(255,255,255,0.8)',
                    zIndex: 10
                }}>
                    {t('preview.specialized.drawioLoading')}
                </div>
            )}
            {iframeSrc && (
                <iframe
                    ref={iframeRef}
                    src={iframeSrc}
                    style={{
                        width: '100%',
                        height: '100%',
                        border: 'none'
                    }}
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
