import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2, Maximize2, Minimize2 } from 'lucide-react';
import { NARROW_BREAKPOINT, useElementWidth } from '../Common/useElementWidth';
import { toggleFullscreenFor, useIsFullscreen } from '../Common/fullscreen';
import { apiFetch, apiUrl, routes } from '../../../../lib/api';
import { useTheme } from '../../../../theme/ThemeContext';
import { schemeOfTheme } from '../../../../theme/theme';
import { randomUUID } from '../../../../utils/randomId';
import { SYSDYNLAB_EMBED_URL, SYSDYNLAB_PROTOCOL, isSysDynLabMessage, type SysDynLabMessage } from './vensim/sysdynlabEmbed';
import styles from './VensimPreview.module.css';
import { useContentUrl } from '../Common/ShareContext';
import { useReadSignal } from '../Common/useReadSignal';

// Vensim .mdl models, opened in SysDynLab's editor (webvensim-integration-2026-10-28.md).
//
// The editor is SysDynLab's own build, vendored under public/libs/sysdynlab from
// its releases, and runs in a same-origin frame under a policy of its own with
// no network (SYSDYNLAB_CONTENT_SECURITY_POLICY): the file goes in and comes out
// as messages (vensim/sysdynlabEmbed.ts). This side reads and writes the file;
// the editor says whether its document differs from the file. When the file is
// written elsewhere (the chat, another window), its new bytes are handed over
// and the editor applies the difference to the open model. Saving is the
// overlay's (its header's button and Ctrl+S, through registerSaveHandler).
//
// The frame is the editor's window and has the box's own size: the editor lays
// itself out for it, with a layout of its own on a phone (webvensim-phone-ui-2026-10-29.md).

type Status = 'booting' | 'loading' | 'ready' | 'error';

/** How long the editor has to say it is listening before the viewer gives up on it. */
const READY_TIMEOUT_MS = 20_000;
/** How long a save waits for the editor to say the document is now the file. */
const SAVED_ACK_MS = 1_000;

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
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const { t, i18n } = useTranslation();
    const scheme = schemeOfTheme(useTheme().theme);
    const lang = (i18n.language || 'en').toLowerCase().startsWith('ja') ? 'ja' : 'en';
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const isFullscreen = useIsFullscreen(() => rootRef.current);
    const canFullscreen = typeof document !== 'undefined' && document.fullscreenEnabled === true;
    const iframeRef = useRef<HTMLIFrameElement>(null);
    // The first paint takes the app's look from the address; later changes go as messages.
    const [src] = useState(() => `${SYSDYNLAB_EMBED_URL}?theme=${scheme}&lang=${lang}`);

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

    const readFile = useCallback(async (signal: AbortSignal) => (await apiFetch(contentUrl, { signal })).arrayBuffer(), [contentUrl]);
    const readSignal = useReadSignal(contentUrl);

    const load = useCallback(async () => {
        const signal = readSignal();
        setStatus('loading');
        setError(null);
        try {
            const version = contentVersion;
            const data = await readFile(signal);
            if (signal.aborted) return;
            sentVersion.current = version;
            post({ type: 'sdl:load', data, name: filename, readOnly, theme: scheme, lang }, [data]);
        } catch (e) {
            if (signal.aborted) return;
            setStatus('error');
            setError(e instanceof Error ? e.message : String(e));
        }
    }, [contentVersion, filename, lang, post, readFile, readOnly, readSignal, scheme]);

    const requestBytes = useCallback((requestId: string) => new Promise<ArrayBuffer>((resolve, reject) => {
        pendingSaves.current.set(requestId, { resolve, reject });
        post({ type: 'sdl:save', requestId });
        window.setTimeout(() => {
            const pending = pendingSaves.current.get(requestId);
            if (!pending) return;
            pendingSaves.current.delete(requestId);
            pending.reject(new Error('timeout'));
        }, 60_000);
    }), [post]);

    /**
     * Resolves on the editor's next `sdl:changed`, or after a moment. The editor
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
            post({ type: 'sdl:saved', requestId });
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
            if (!isSysDynLabMessage(evt.data)) return;
            const msg: SysDynLabMessage = evt.data;
            switch (msg.type) {
                case 'sdl:ready':
                    if (msg.protocol !== SYSDYNLAB_PROTOCOL) {
                        setStatus('error');
                        setError(t('preview.vensim.unsupported', { protocol: msg.protocol }));
                        return;
                    }
                    void load();
                    return;
                case 'sdl:loaded':
                    setStatus('ready');
                    setWarnings(msg.warnings.map((w) => (w.line ? `${w.line}: ${w.message}` : w.message)));
                    markDirty(false);
                    return;
                case 'sdl:load-error':
                    setStatus('error');
                    setError(msg.message);
                    return;
                case 'sdl:changed':
                    markDirty(msg.dirty);
                    changeWaiters.current.forEach((done) => done());
                    return;
                case 'sdl:save-data':
                case 'sdl:save-error': {
                    const pending = pendingSaves.current.get(msg.requestId);
                    if (!pending) return;
                    pendingSaves.current.delete(msg.requestId);
                    if (msg.type === 'sdl:save-data') pending.resolve(msg.data);
                    else pending.reject(new Error(msg.message));
                    return;
                }
                case 'sdl:save-shortcut':
                    if (!readOnly && dirtyRef.current) void save();
                    return;
                case 'sdl:external-applied':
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
        if (status === 'ready') post({ type: 'sdl:config', theme: scheme, lang });
    }, [lang, post, scheme, status]);

    // The file was written (by the chat, in another window, or by our own save):
    // the editor applies what changed and ignores the bytes it saved itself.
    useEffect(() => {
        if (status !== 'ready' || contentVersion === undefined || sentVersion.current === undefined) return;
        if (contentVersion <= sentVersion.current) return;
        sentVersion.current = contentVersion;
        const controller = new AbortController();
        const { signal } = controller;
        readFile(signal)
            .then((data) => { if (!signal.aborted) post({ type: 'sdl:external-change', data }, [data]); })
            .catch((e: unknown) => { if (!signal.aborted) console.error('Vensim reload failed:', e); });
        return () => controller.abort();
    }, [contentVersion, post, readFile, status]);

    const statusText = saving ? t('preview.vensim.saving') : saveError ? `${t('preview.vensim.saveFailed')}: ${saveError}` : '';
    const fullscreenButton = canFullscreen && narrow;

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

            <div className={styles.editorArea}>
                {/* no-sandbox: the vendored SysDynLab editor (same origin) is the editor, not untrusted content, and needs its worker and storage; it runs under a policy of its own that allows no network (SYSDYNLAB_CONTENT_SECURITY_POLICY). */}
                <iframe
                    ref={iframeRef}
                    title={filename}
                    src={src}
                    className={styles.editorFrame}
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
