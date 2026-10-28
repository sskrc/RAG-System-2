import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2, Maximize2, Minimize2 } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { NARROW_BREAKPOINT, useElementSize, useElementWidth } from '../Common/useElementWidth';
import { toggleFullscreenFor, useIsFullscreen } from '../Common/fullscreen';
import { apiFetch, apiUrl, routes } from '../../../../lib/api';
import { useTheme } from '../../../../theme/ThemeContext';
import { schemeOfTheme } from '../../../../theme/theme';
import { randomUUID } from '../../../../utils/randomId';
import { WEBVENSIM_EMBED_URL, WEBVENSIM_PROTOCOL, isWebVensimMessage, type WebVensimMessage } from './vensim/webvensimEmbed';
import styles from './VensimPreview.module.css';

// Vensim .mdl models, opened in WebVensim's editor (webvensim-integration-2026-10-28.md).
//
// The editor is WebVensim's own build, vendored under public/libs/webvensim from
// its releases, and runs in a same-origin frame under a policy of its own with
// no network (WEBVENSIM_CONTENT_SECURITY_POLICY): the file goes in and comes out
// as messages (vensim/webvensimEmbed.ts). This side reads and writes the file;
// the editor says whether its document differs from the file. When the file is
// written elsewhere (the chat, another window), its new bytes are handed over
// and the editor applies the difference to the open model. Saving is the
// overlay's (its header's button and Ctrl+S, through registerSaveHandler).
//
// WebVensim's editor lays out for a desktop window. In a smaller box it is laid
// out at EDITOR_LAYOUT and the frame is scaled down from outside, as Scratch's
// is (mobile-viewer-ui-2026-10-05.md): scaling the element keeps the editor's
// own coordinates, so a finger stays on what it drags.

type Status = 'booting' | 'loading' | 'ready' | 'error';

/** How long the editor has to say it is listening before the viewer gives up on it. */
const READY_TIMEOUT_MS = 20_000;
/** How long a save waits for the editor to say the document is now the file. */
const SAVED_ACK_MS = 1_000;
/** The smallest box WebVensim's editor lays out in without its panels squeezing the diagram away. */
const EDITOR_LAYOUT = { width: 960, height: 560 };

/** The scale that fits the editor's layout into `box`; never enlarges. */
const editorScale = (box: { width: number; height: number }) =>
    box.width <= 0 || box.height <= 0 ? 1 : Math.min(1, box.width / EDITOR_LAYOUT.width, box.height / EDITOR_LAYOUT.height);

interface VensimPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    readOnly?: boolean;
    /** The file's content version: a new one is a write, here or elsewhere. */
    contentVersion?: number;
    onDirtyStateChange?: (dirty: boolean) => void;
    registerSaveHandler?: (handler: () => Promise<boolean>) => () => void;
}

interface Pending<T> {
    resolve: (value: T) => void;
    reject: (err: Error) => void;
}

const VensimPreview: React.FC<VensimPreviewProps> = ({
    fileUuid,
    filename,
    shareToken,
    readOnly = false,
    contentVersion,
    onDirtyStateChange,
    registerSaveHandler,
}) => {
    const { t, i18n } = useTranslation();
    const scheme = schemeOfTheme(useTheme().theme);
    const lang = (i18n.language || 'en').toLowerCase().startsWith('ja') ? 'ja' : 'en';
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const isFullscreen = useIsFullscreen(() => rootRef.current);
    const canFullscreen = typeof document !== 'undefined' && document.fullscreenEnabled === true;
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const areaRef = useRef<HTMLDivElement>(null);
    const area = useElementSize(areaRef);
    // The first paint takes the app's look from the address; later changes go as messages.
    const [src] = useState(() => `${WEBVENSIM_EMBED_URL}?theme=${scheme}&lang=${lang}`);

    const [status, setStatus] = useState<Status>('booting');
    const [error, setError] = useState<string | null>(null);
    const [warnings, setWarnings] = useState<string[]>([]);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);

    const dirtyRef = useRef(false);
    const savingRef = useRef(false);
    const pendingSaves = useRef(new Map<string, Pending<ArrayBuffer>>());
    const changeWaiters = useRef(new Set<() => void>());
    /** The content version the editor's document was last given. */
    const sentVersion = useRef<number | undefined>(undefined);

    const post = useCallback((msg: Record<string, unknown>, transfer: Transferable[] = []) => {
        iframeRef.current?.contentWindow?.postMessage(msg, window.location.origin, transfer);
    }, []);

    const markDirty = useCallback((next: boolean) => {
        dirtyRef.current = next;
        onDirtyStateChange?.(next);
    }, [onDirtyStateChange]);

    const readFile = useCallback(async () => (await apiFetch(buildContentUrl(fileUuid, shareToken))).arrayBuffer(), [fileUuid, shareToken]);

    const load = useCallback(async () => {
        setStatus('loading');
        setError(null);
        try {
            const version = contentVersion;
            const data = await readFile();
            sentVersion.current = version;
            post({ type: 'wv:load', data, name: filename, readOnly, theme: scheme, lang }, [data]);
        } catch (e) {
            setStatus('error');
            setError(e instanceof Error ? e.message : String(e));
        }
    }, [contentVersion, filename, lang, post, readFile, readOnly, scheme]);

    const requestBytes = useCallback((requestId: string) => new Promise<ArrayBuffer>((resolve, reject) => {
        pendingSaves.current.set(requestId, { resolve, reject });
        post({ type: 'wv:save', requestId });
        window.setTimeout(() => {
            const pending = pendingSaves.current.get(requestId);
            if (!pending) return;
            pendingSaves.current.delete(requestId);
            pending.reject(new Error('timeout'));
        }, 60_000);
    }), [post]);

    /**
     * Resolves on the editor's next `wv:changed`, or after a moment. The editor
     * says only when its state changes: no word means an edit made while the
     * file was being stored keeps the document unsaved.
     */
    const nextChange = useCallback(() => new Promise<void>((resolve) => {
        const done = () => {
            changeWaiters.current.delete(done);
            resolve();
        };
        changeWaiters.current.add(done);
        window.setTimeout(done, SAVED_ACK_MS);
    }), []);

    const save = useCallback(async (): Promise<boolean> => {
        if (readOnly || savingRef.current || status !== 'ready') return false;
        savingRef.current = true;
        setSaving(true);
        setSaveError(null);
        try {
            const requestId = randomUUID();
            const bytes = await requestBytes(requestId);
            // Write path: the registry passes readOnly={isShareMode}, so a share
            // visitor never reaches save().
            await apiFetch(apiUrl(routes.file, { uuid: fileUuid }), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: bytes,
            });
            const acknowledged = nextChange();
            post({ type: 'wv:saved', requestId });
            await acknowledged;
            return true;
        } catch (e) {
            console.error('Vensim save failed:', e);
            setSaveError(e instanceof Error ? e.message : String(e));
            return false;
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    }, [fileUuid, nextChange, post, readOnly, requestBytes, status]);

    // Let the overlay's unsaved-changes dialog save through us.
    useEffect(() => {
        if (!registerSaveHandler || readOnly) return;
        return registerSaveHandler(save);
    }, [registerSaveHandler, readOnly, save]);

    useEffect(() => {
        const onMessage = (evt: MessageEvent) => {
            const win = iframeRef.current?.contentWindow;
            if (!win || evt.source !== win || evt.origin !== window.location.origin) return;
            if (!isWebVensimMessage(evt.data)) return;
            const msg: WebVensimMessage = evt.data;
            switch (msg.type) {
                case 'wv:ready':
                    if (msg.protocol !== WEBVENSIM_PROTOCOL) {
                        setStatus('error');
                        setError(t('preview.vensim.unsupported', { protocol: msg.protocol }));
                        return;
                    }
                    void load();
                    return;
                case 'wv:loaded':
                    setStatus('ready');
                    setWarnings(msg.warnings.map((w) => (w.line ? `${w.line}: ${w.message}` : w.message)));
                    markDirty(false);
                    return;
                case 'wv:load-error':
                    setStatus('error');
                    setError(msg.message);
                    return;
                case 'wv:changed':
                    markDirty(msg.dirty);
                    changeWaiters.current.forEach((done) => done());
                    return;
                case 'wv:save-data':
                case 'wv:save-error': {
                    const pending = pendingSaves.current.get(msg.requestId);
                    if (!pending) return;
                    pendingSaves.current.delete(msg.requestId);
                    if (msg.type === 'wv:save-data') pending.resolve(msg.data);
                    else pending.reject(new Error(msg.message));
                    return;
                }
                case 'wv:save-shortcut':
                    if (!readOnly && dirtyRef.current) void save();
                    return;
                case 'wv:external-applied':
                    return;
            }
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [load, markDirty, readOnly, save, t]);

    // An editor that never says it is listening: the vendored files are missing
    // (a 404 in the frame says nothing to this side) or did not start.
    useEffect(() => {
        if (status !== 'booting') return;
        const timer = window.setTimeout(() => {
            setStatus('error');
            setError(t('preview.vensim.noEditor'));
        }, READY_TIMEOUT_MS);
        return () => window.clearTimeout(timer);
    }, [status, t]);

    // The app's look, after the first paint.
    useEffect(() => {
        if (status === 'ready') post({ type: 'wv:config', theme: scheme, lang });
    }, [lang, post, scheme, status]);

    // The file was written (by the chat, in another window, or by our own save):
    // the editor applies what changed and ignores the bytes it saved itself.
    useEffect(() => {
        if (status !== 'ready' || contentVersion === undefined || sentVersion.current === undefined) return;
        if (contentVersion <= sentVersion.current) return;
        sentVersion.current = contentVersion;
        readFile()
            .then((data) => post({ type: 'wv:external-change', data }, [data]))
            .catch((e: unknown) => console.error('Vensim reload failed:', e));
    }, [contentVersion, post, readFile, status]);

    const statusText = saving ? t('preview.vensim.saving') : saveError ? `${t('preview.vensim.saveFailed')}: ${saveError}` : '';
    const fullscreenButton = canFullscreen && narrow;
    const scale = editorScale(area);
    const frameBox: React.CSSProperties | undefined = scale < 1
        ? { width: `${area.width / scale}px`, height: `${area.height / scale}px`, transform: `scale(${scale})` }
        : undefined;

    return (
        <div ref={rootRef} className="vw-shell">
            {(statusText || warnings.length > 0 || fullscreenButton) && (
                <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                    <span
                        title={statusText}
                        className={`ui-text-ellipsis ${styles.saveStatus} ${saveError ? styles.saveStatusFailed : styles.saveStatusQuiet}`}
                    >
                        {statusText}
                    </span>
                    {warnings.length > 0 && (
                        <span title={warnings.join('\n')} className={`ui-text-ellipsis ${styles.warnings}`}>
                            {t('preview.vensim.warnings', { count: warnings.length })}
                        </span>
                    )}
                    {fullscreenButton && (
                        <div className="vw-bar-actions">
                            {/* On a phone the editor gets the whole screen this way.
                                iPhone Safari has no element fullscreen, and there the
                                button is not shown. */}
                            <button
                                type="button"
                                onClick={() => toggleFullscreenFor(rootRef.current)}
                                className={`ui-tab-btn${isFullscreen ? ' is-active' : ''}`}
                                title={t(isFullscreen ? 'preview.vensim.exitFullscreen' : 'preview.vensim.fullscreen')}
                                aria-label={t(isFullscreen ? 'preview.vensim.exitFullscreen' : 'preview.vensim.fullscreen')}
                            >
                                {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                            </button>
                        </div>
                    )}
                </div>
            )}

            {/* `overflow: hidden`: a scaled frame keeps its unscaled layout box. */}
            <div ref={areaRef} className={styles.editorArea}>
                {/* no-sandbox: the vendored WebVensim editor (same origin) is the editor, not untrusted content, and needs its worker and storage; it runs under a policy of its own that allows no network (WEBVENSIM_CONTENT_SECURITY_POLICY). */}
                <iframe
                    ref={iframeRef}
                    title={filename}
                    src={src}
                    className={`${styles.editorFrame} ${frameBox ? styles.editorFrameScaled : styles.editorFrameFit}`}
                    style={frameBox}
                    allow="clipboard-read; clipboard-write; fullscreen"
                />
                {status !== 'ready' && (
                    // `.status-pane` directly rather than <StatusPane>: it has to
                    // cover the frame, which a class of the pane cannot express.
                    <div
                        className={`status-pane status-pane--filled status-pane--overlay status-pane--stacked status-pane--padded${status === 'error' ? ' status-pane--error' : ''} ${styles.loadOverlay}`}
                    >
                        {status === 'error' ? (
                            <>
                                <AlertCircle size={32} />
                                <span>{t('preview.vensim.loadFailed')}{error ? ` (${error})` : ''}</span>
                            </>
                        ) : (
                            <>
                                <Loader2 size={24} className="animate-spin" />
                                <span>{t('preview.vensim.loading')}</span>
                            </>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};

export default VensimPreview;
