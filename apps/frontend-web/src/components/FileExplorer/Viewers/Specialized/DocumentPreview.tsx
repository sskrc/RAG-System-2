import React, { useEffect, useEffectEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, apiFetch, isApiError } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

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
            // On a share, the identifier names the file as well (PA-81): the
            // share alone resolved to its folder, so no Office file inside a
            // shared folder opened. A file share names its own file the same way.
            const wopiIdentifier = shareToken
                ? (fileUuid ? `share_${shareToken}_${fileUuid}` : `share_${shareToken}`)
                : fileUuid;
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
                    const tokenPath = `shares/${encodeURIComponent(shareToken)}/wopi-token`
                        + (fileUuid ? `?uuid=${encodeURIComponent(fileUuid)}` : '');
                    const response = await apiFetch(api.public(tokenPath), {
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

    // Fetching the WOPI token and building the editor URL is a wait, so this is
    // the app's shared "this pane is loading" panel rather than a padded line of
    // text. It is app chrome and follows the theme: nothing of the document is
    // on screen yet for it to agree with.
    if (!iframeUrl) return <StatusPane tone="loading">{t('preview.specialized.officeInitializing')}</StatusPane>;

    return (
        // Collabora renders a white document page inside its own light editor
        // chrome, and the app does not repaint somebody else's document. So the
        // wrapper is a theme island rather than a second hand-written palette:
        // `data-theme="light"` makes every token below it resolve to its light
        // value, so `.vw-paper`'s ground is the page white the hand-written
        // #f3f4f6 / #fff pair was approximating, and it stays that way when the
        // app chrome around the viewer goes dark.
        <div
            className="vw-paper"
            data-theme="light"
            style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}
        >
            {/* `.vw-paper-frame--fill` is the shared frame for somebody else's
                document filling a viewer: width, height, no border, and the
                same page ground as the wrapper.

                The justification below has to stay on the line directly above
                the tag - iframeSandbox.test.ts reads `lines[line - 1]` and
                nothing else, so a comment slipped in between silently
                unjustifies the frame. */}
            {/* no-sandbox: Collabora Online's editor (WOPI postMessage, clipboard, dialogs, print/download) does not run sandboxed. remaining.md 21. */}
            <iframe
                src={iframeUrl}
                className="vw-paper-frame vw-paper-frame--fill"
                title={filename}
                allow="autoplay; camera; microphone; display-capture"
            />
        </div>
    );
};

export default DocumentPreview;
