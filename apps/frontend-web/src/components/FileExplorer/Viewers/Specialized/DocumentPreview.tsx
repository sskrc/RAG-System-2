import React, { useEffect, useEffectEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, apiFetch, isApiError } from '../../../../lib/api';

interface DocumentPreviewProps {
    fileUuid: string;
    filename: string;
    onDirtyStateChange?: (dirty: boolean) => void;
    readOnly?: boolean;
    shareToken?: string;
}


const DocumentPreview: React.FC<DocumentPreviewProps> = ({ fileUuid, filename, onDirtyStateChange, readOnly, shareToken }) => {
    const { t, i18n } = useTranslation();
    const [iframeUrl, setIframeUrl] = useState<string>('');

    // The setup effect below fetches a WOPI token and (re)loads the Collabora
    // iframe, so it must only re-run when the document identity or its
    // permissions change. The dirty-state callback is read through an Effect
    // Event so a new callback identity never reloads the open document.
    const notifyDirtyState = useEffectEvent((dirty: boolean) => {
        onDirtyStateChange?.(dirty);
    });

    useEffect(() => {
        let cancelled = false;

        const buildIframeUrl = async () => {
            const collaboraUrl = window.location.origin;
            const wopiIdentifier = shareToken ? `share_${shareToken}` : fileUuid;
            // Prefer the backend-provided WOPISrc (a fixed internal callback
            // URL) so Collabora never depends on the public host name; fall
            // back to our own origin when none is configured.
            let wopiSrc = `${window.location.origin}${api.wopiFiles(wopiIdentifier)}`;
            try {
                const wopiSrcResponse = await apiFetch(api.public(`wopi/src/${encodeURIComponent(wopiIdentifier)}`));
                if (wopiSrcResponse.ok) {
                    const wopiSrcData = await wopiSrcResponse.json();
                    if (wopiSrcData.wopi_src) wopiSrc = wopiSrcData.wopi_src;
                }
            } catch {
                // Keep the origin-based fallback.
            }
            const lang = i18n.language || 'en';
            let accessToken = '';

            if (shareToken) {
                // Collabora fetches the document server-side without our share
                // cookie, so obtain a signed token that proves this browser
                // already passed the share's password check. Older backends
                // without the endpoint accept the bare share token for
                // password-less shares.
                try {
                    const response = await apiFetch(api.public(`shares/${encodeURIComponent(shareToken)}/wopi-token`), {
                        credentials: 'include',
                    });
                    const data = await response.json();
                    accessToken = data.access_token;
                } catch (error) {
                    // An older backend has no such route; a password-less
                    // share accepts the bare token, so a 404 is a downgrade
                    // path rather than a failure.
                    if (isApiError(error) && error.status === 404) {
                        accessToken = shareToken;
                    } else {
                        throw error;
                    }
                }
            } else {
                // The share branch above uses the public wopi-token route; this is
                // the private counterpart.
                const response = await apiFetch(api.fs(`wopi/token/${encodeURIComponent(fileUuid)}`), {
                    credentials: 'include',
                });
                const data = await response.json();
                accessToken = data.access_token;
            }

            // Tell the backend proxy which websocket origin the browser can
            // actually reach; this keeps the office feature working no matter
            // which host/scheme the app is published under.
            const wsOrigin = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}`;
            let url = `${collaboraUrl}/browser/dist/cool.html?WOPISrc=${encodeURIComponent(wopiSrc)}&access_token=${encodeURIComponent(accessToken)}&lang=${encodeURIComponent(lang)}&app_ws_origin=${encodeURIComponent(wsOrigin)}`;
            if (readOnly || shareToken) {
                url += '&permission=readonly';
            }

            if (!cancelled) {
                setIframeUrl(url);
            }
        };

        buildIframeUrl().catch((err) => {
            console.error('Failed to initialize office preview:', err);
            if (!cancelled) setIframeUrl('');
        });

        // Collabora Online postMessage API. The Collabora iframe is served from
        // our own origin (collaboraUrl = window.location.origin), so only accept
        // messages from that origin and ignore anything from other windows.
        const handleMessage = (e: MessageEvent) => {
            if (e.origin !== window.location.origin) {
                return;
            }
            try {
                const data = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;

                if (data.MessageId === 'App_HasChanges') {
                    notifyDirtyState(data.Values.HasChanges);
                } else if (data.MessageId === 'Doc_StatusChanged') {
                    // Doc state changed, could be used for dirty state as well
                }
            } catch {
                // Not a JSON message or not from Collabora
            }
        };

        window.addEventListener('message', handleMessage);
        return () => {
            cancelled = true;
            window.removeEventListener('message', handleMessage);
        };
    }, [fileUuid, shareToken, readOnly, i18n.language]);

    if (!iframeUrl) return <div style={{ padding: 'var(--space-7)', textAlign: 'center' }}>{t('preview.specialized.officeInitializing')}</div>;

    return (
        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: '#f3f4f6' }}>
            {/* no-sandbox: Collabora Online's editor (WOPI postMessage, clipboard, dialogs, print/download) does not run sandboxed. docs/problem/remaining.md 21. */}
            <iframe
                src={iframeUrl}
                style={{
                    width: '100%',
                    height: '100%',
                    border: 'none',
                    background: '#fff'
                }}
                title={filename}
                allow="autoplay; camera; microphone; display-capture"
            />
        </div>
    );
};

export default DocumentPreview;
