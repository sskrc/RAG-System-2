import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch, apiUrl, routes } from '../../../../lib/api';
import { AlertCircle, RotateCcw } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import styles from './DocumentPreview.module.css';

/** Collabora's page, through the backend (`api::collabora`). */
const OFFICE_PAGE = '/browser/dist/cool.html';

interface DocumentPreviewProps {
    fileUuid: string;
    filename: string;
    readOnly?: boolean;
    shareToken?: string;
    /**
     * A file outside the explorer (a conversation's): where its WOPI
     * identifier and token are asked (`{identifier, access_token}`). It opens
     * read only (chat-attachment-office-2026-11-30.md).
     */
    wopiFrom?: string;
}

/**
 * An Office document in Collabora. Collabora saves through WOPI on its own,
 * and when the frame closes it saves what is left (checked on dev
 * 2026-10-16), so this viewer has no save and no unsaved state for the
 * preview to ask about.
 */
const DocumentPreview: React.FC<DocumentPreviewProps> = ({ fileUuid, filename, readOnly, shareToken, wopiFrom }) => {
    const { t, i18n } = useTranslation();
    const [iframeUrl, setIframeUrl] = useState<string>('');
    // The token was refused or could not be had: said, not left loading.
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);

    // Fetches a WOPI token and (re)loads the Collabora iframe: only when the
    // document or its permissions change, or when it is tried again.
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;

        const buildIframeUrl = async () => {
            const collaboraUrl = window.location.origin;
            // A conversation's file: its owner names it and gives the token at once.
            let detached: { identifier: string; access_token: string } | null = null;
            if (wopiFrom) {
                const response = await apiFetch(wopiFrom, { credentials: 'include', signal });
                if (!response.ok) throw new Error(`office token: ${response.status}`);
                detached = await response.json();
            }
            // On a share, the identifier names the file as well (PA-81): the
            // share alone resolved to its folder, so no Office file inside a
            // shared folder opened. A file share names its own file the same way.
            const wopiIdentifier = detached
                ? detached.identifier
                : shareToken
                  ? (fileUuid ? `share_${shareToken}_${fileUuid}` : `share_${shareToken}`)
                  : fileUuid;
            // Prefer the backend-provided WOPISrc (a fixed internal callback
            // URL) so Collabora never depends on the public host name; fall
            // back to our own origin when none is configured.
            let wopiSrc = `${window.location.origin}${apiUrl(routes.wopiFile, { uuid: wopiIdentifier })}`;
            try {
                const wopiSrcResponse = await apiFetch(apiUrl(routes.wopiSrc, { identifier: wopiIdentifier }), { signal });
                if (wopiSrcResponse.ok) {
                    const wopiSrcData = await wopiSrcResponse.json();
                    if (wopiSrcData.wopi_src) wopiSrc = wopiSrcData.wopi_src;
                }
            } catch {
                if (signal.aborted) return;
                // Keep the origin-based fallback.
            }
            const lang = i18n.language || 'en';
            let accessToken = '';

            if (detached) {
                accessToken = detached.access_token;
            } else if (shareToken) {
                // Collabora fetches the document server-side without our share
                // cookie, so obtain a signed token that proves this browser
                // already passed the share's password check.
                const response = await apiFetch(
                    apiUrl(routes.shareWopiToken, { token: shareToken }, { query: { uuid: fileUuid || undefined } }),
                    { credentials: 'include', signal });
                if (!response.ok) throw new Error(`share wopi token: ${response.status}`);
                const data = await response.json();
                accessToken = data.access_token;
            } else {
                // The share branch above uses the public wopi-token route; this is
                // the private counterpart.
                const response = await apiFetch(apiUrl(routes.wopiToken, { uuid: fileUuid }), { credentials: 'include', signal });
                if (!response.ok) throw new Error(`wopi token: ${response.status}`);
                const data = await response.json();
                accessToken = data.access_token;
            }

            // Tell the backend proxy which websocket origin the browser can
            // actually reach; this keeps the office feature working no matter
            // which host/scheme the app is published under.
            const wsOrigin = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}`;
            let url = `${collaboraUrl}${OFFICE_PAGE}?WOPISrc=${encodeURIComponent(wopiSrc)}&access_token=${encodeURIComponent(accessToken)}&lang=${encodeURIComponent(lang)}&app_ws_origin=${encodeURIComponent(wsOrigin)}`;
            if (readOnly || shareToken || detached) {
                url += '&permission=readonly';
            }

            if (!signal.aborted) {
                setFailed(false);
                setIframeUrl(url);
            }
        };

        // Whether the office server answers at all: with it down the page's
        // address answers 502 and JSON, which the frame showed as it was
        // (feature-gaps-2026-12-28.md 23). Asked beside the token, and the
        // frame does not wait for it, so an ordinary opening takes no longer.
        const officeAnswers = async () => {
            await apiFetch(`${window.location.origin}${OFFICE_PAGE}`, { signal });
        };

        Promise.all([buildIframeUrl(), officeAnswers()]).catch((err) => {
            // The other of the two may still be on its way: it must not bring the frame back.
            if (signal.aborted) return;
            controller.abort();
            console.error('Failed to initialize office preview:', err);
            setIframeUrl('');
            setFailed(true);
        });

        return () => {
            controller.abort();
        };
    }, [fileUuid, shareToken, readOnly, wopiFrom, i18n.language, attempt]);

    // Fetching the WOPI token and building the editor URL is a wait, so this is
    // the app's shared "this pane is loading" panel rather than a padded line of
    // text. It is app chrome and follows the theme: nothing of the document is
    // on screen yet for it to agree with.
    if (failed) {
        return (
            <div role="alert" className="status-pane status-pane--filled status-pane--stacked status-pane--padded status-pane--error">
                <AlertCircle size={32} />
                <span>{t('preview.specialized.officeFailed')}</span>
                <button
                    type="button"
                    className="ui-secondary-action"
                    onClick={() => {
                        setFailed(false);
                        setAttempt((current) => current + 1);
                    }}
                >
                    <RotateCcw size={16} />
                    {t('errors.boundary.retry')}
                </button>
            </div>
        );
    }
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
            className={`vw-paper ${styles.officeIsland}`}
            data-theme="light"
        >
            {/* `.vw-paper-frame--fill` is the shared frame for somebody else's
                document filling a viewer: width, height, no border, and the
                same page ground as the wrapper.

                The justification below has to stay on the line directly above
                the tag - iframeSandbox.test.ts reads `lines[line - 1]` and
                nothing else, so a comment slipped in between silently
                unjustifies the frame. */}
            {/* no-sandbox: Collabora Online's editor (WOPI postMessage, clipboard, dialogs, print/download) does not run sandboxed. */}
            <iframe
                src={iframeUrl}
                className="vw-paper-frame vw-paper-frame--fill"
                title={filename}
                allow="autoplay"
            />
        </div>
    );
};

export default DocumentPreview;
