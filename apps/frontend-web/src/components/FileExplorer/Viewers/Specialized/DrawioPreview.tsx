import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { useTranslation } from 'react-i18next';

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

    useEffect(() => {
        // diagrams.net integration via postMessage
        const handleMessage = async (evt: MessageEvent) => {
            if (evt.origin !== 'https://embed.diagrams.net') return;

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
                const resolveUrl = () => {
                    if (shareToken) {
                        let url = `/api/v1/public/shares/${shareToken}/content`;
                        const uuid = fileUuid?.trim();
                        if (uuid) url += `?uuid=${encodeURIComponent(uuid)}`;
                        return url;
                    }
                    return `/api/fs/files/${fileUuid}`;
                };

                const response = await axios.get(resolveUrl(), { responseType: 'text' });
                const xml = response.data;

                if (iframeRef.current?.contentWindow) {
                    iframeRef.current.contentWindow.postMessage(JSON.stringify({
                        action: 'load',
                        xml: xml,
                        autosave: readOnly ? 0 : 1 // Disable autosave in read-only mode
                    }), 'https://embed.diagrams.net');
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
                await axios.put(`/api/fs/files/${fileUuid}`, { content: xml });
                console.log('Draw.io file saved successfully');
                onDirtyStateChange?.(false);
            } catch (err) {
                console.error('Failed to save draw.io content:', err);
            }
        };

        window.addEventListener('message', handleMessage);
        return () => window.removeEventListener('message', handleMessage);
    }, [fileUuid, i18n.language, shareToken, shareSubPath, readOnly]);

    if (error) {
        return (
            <div style={{ padding: '40px', textAlign: 'center', color: '#ef4444' }}>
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
            <iframe
                ref={iframeRef}
                src={`https://embed.diagrams.net/?embed=1&proto=json&spin=1&lang=${i18n.language === 'ja' ? 'ja' : 'en'}${readOnly ? '&saveAndExit=0&noSaveBtn=1&noExitBtn=1' : ''}`}
                style={{
                    width: '100%',
                    height: '100%',
                    border: 'none'
                }}
                title={filename}
            />
        </div>
    );
};

export default DrawioPreview;
