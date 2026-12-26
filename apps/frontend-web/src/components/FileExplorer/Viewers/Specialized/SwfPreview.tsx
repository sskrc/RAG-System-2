import React, { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2 } from 'lucide-react';
import { apiFetch } from '../../../../lib/api';
import { useFileUrls } from '../Common/ShareContext';
import { STAGE } from '../Common/viewerPalette';
import styles from './SwfPreview.module.css';

// Flash player via Ruffle (WebAssembly), in a sandboxed frame of its own
// (public/swf-frame.html). In the app's document a movie's requests went out
// with the viewer's session and their answers were readable (SC-1); in the
// frame the origin is opaque, so neither holds. The movie is fetched here,
// where the session is, and handed over as bytes.

interface SwfPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type FrameMessage = { type?: unknown; message?: unknown } | null;

const MAX_ERROR_LENGTH = 300;

const SwfStage: React.FC<{ url: string; filename: string }> = ({ url, filename }) => {
    const { t } = useTranslation();
    const frameRef = useRef<HTMLIFrameElement>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    // A layout effect, so the listener is in place before the frame can load
    // and say it is ready (as in ScriptedPreviewFrame).
    useLayoutEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        let movie: ArrayBuffer | null = null;
        let frameReady = false;
        let handedOver = false;
        const fail = (message: string) => {
            if (signal.aborted) return;
            setError(message.slice(0, MAX_ERROR_LENGTH));
            setLoading(false);
        };
        const handOver = () => {
            const frame = frameRef.current?.contentWindow;
            if (handedOver || !frameReady || !movie || !frame) return;
            handedOver = true;
            // The frame is an opaque origin, so '*' is the only target that
            // reaches it; it is the frame made above, and the bytes are the
            // movie it is there to play.
            frame.postMessage({ type: 'swf-frame:load', swf: movie, name: filename, ground: STAGE.ground }, '*', [movie]);
        };
        const onMessage = (event: MessageEvent) => {
            if (signal.aborted || event.source !== frameRef.current?.contentWindow) return;
            const data = event.data as FrameMessage;
            if (data?.type === 'swf-frame:ready') {
                frameReady = true;
                handOver();
            } else if (data?.type === 'swf-frame:loaded') {
                setLoading(false);
            } else if (data?.type === 'swf-frame:error') {
                fail(typeof data.message === 'string' ? data.message : 'Failed to play the movie');
            }
        };
        window.addEventListener('message', onMessage);
        apiFetch(url, { signal })
            .then((response) => response.arrayBuffer())
            .then((bytes) => {
                if (signal.aborted) return;
                movie = bytes;
                handOver();
            })
            .catch((e: unknown) => fail(e instanceof Error ? e.message : String(e)));
        return () => {
            controller.abort();
            window.removeEventListener('message', onMessage);
        };
    }, [url, filename]);

    return (
        // Ruffle paints the movie itself, so the box it fills is a media stage
        // and keeps the fixed `--media-ground` the old `#000` was reaching
        // for - a Flash frame is judged against a constant, not against the
        // chrome of the week. Only the width and height stay inline: `.vw-stage`
        // is written to be a flex item and carries no size of its own.
        <div className={`vw-stage ${styles.stage}`}>
            {/* Both states use `.status-pane` directly rather than <StatusPane>
                because they need the z-index: the frame comes later in tree
                order and would otherwise paint over a sibling overlay that
                carries no stacking order. `--filled` is new - these panels used
                to print `--text-muted` straight onto the black stage, which is
                dark-on-dark once the theme is light, and the stage is empty in
                both states anyway. */}
            {loading && !error && (
                <div className={`status-pane status-pane--on-media status-pane--overlay ${styles.loadingPane}`}>
                    <Loader2 size={24} className="animate-spin" />
                    <span>{t('preview.loadingPreview')}</span>
                </div>
            )}
            {error && (
                <div className={`status-pane status-pane--on-media status-pane--overlay status-pane--stacked status-pane--padded status-pane--error ${styles.errorPane}`}>
                    <AlertCircle size={32} />
                    <span>{error}</span>
                </div>
            )}
            {/* allow-scripts only: an opaque origin, no forms, no navigation of
                the app, no pop-ups, no downloads. */}
            <iframe
                ref={frameRef}
                title={filename}
                sandbox="allow-scripts"
                src="/swf-frame.html"
                className={styles.playerFrame}
                style={{ background: STAGE.ground }}
            />
        </div>
    );
};

const SwfPreview: React.FC<SwfPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { contentUrl } = useFileUrls({ shareToken });
    const url = contentUrl(fileUuid);
    // A fresh frame per movie: the frame takes one (swf-frame.js).
    return <SwfStage key={`${url}|${filename}`} url={url} filename={filename} />;
};

export default SwfPreview;
