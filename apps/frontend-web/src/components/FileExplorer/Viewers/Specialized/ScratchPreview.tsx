import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2, Save } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth } from '../Common/useElementWidth';
import { api, apiFetch } from '../../../../lib/api';

// Scratch 3 projects (.sb3 / .sb2 / .sb) opened in the official editor.
//
// The editor is the standalone scratch-gui build vendored under
// public/libs/scratch/ and runs in a same-origin iframe (it ships its own React
// and global CSS, so it cannot be mounted in this tree). editor.html and this
// component talk over postMessage:
//   host -> editor: scratch:load {buffer,name} | scratch:save {requestId} |
//                   scratch:saved | scratch:mode {mode}
//   editor -> host: scratch:ready | scratch:loaded | scratch:load-error |
//                   scratch:changed {changed} | scratch:save-data {buffer} |
//                   scratch:save-error | scratch:save-shortcut (Ctrl+S)
// Saving serialises the VM to .sb3 and PUTs the bytes to the file endpoint.

const EDITOR_URL = '/libs/scratch/editor.html';
// Below this the full editor (min 1024px) would only scroll: start in player mode.
const EDITOR_MIN_WIDTH = 900;

type Mode = 'editor' | 'player';
type Status = 'booting' | 'loading' | 'ready' | 'error';

interface ScratchPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    readOnly?: boolean;
    onDirtyStateChange?: (dirty: boolean) => void;
    registerSaveHandler?: (handler: (() => Promise<boolean>) | null) => void;
}

interface PendingSave {
    resolve: (buffer: ArrayBuffer) => void;
    reject: (err: Error) => void;
}

const ScratchPreview: React.FC<ScratchPreviewProps> = ({
    fileUuid,
    filename,
    shareToken,
    readOnly = false,
    onDirtyStateChange,
    registerSaveHandler,
}) => {
    const { t, i18n } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const iframeRef = useRef<HTMLIFrameElement>(null);

    // The initial mode is decided once from the measured width; the iframe is
    // not mounted until the width is known so the editor never flashes.
    const [initialMode, setInitialMode] = useState<Mode | null>(null);
    useEffect(() => {
        if (initialMode === null && width > 0) setInitialMode(width < EDITOR_MIN_WIDTH ? 'player' : 'editor');
    }, [width, initialMode]);
    const [mode, setMode] = useState<Mode>('editor');
    useEffect(() => { if (initialMode) setMode(initialMode); }, [initialMode]);

    const [status, setStatus] = useState<Status>('booting');
    const [error, setError] = useState<string | null>(null);
    const [dirty, setDirty] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [savedOnce, setSavedOnce] = useState(false);

    const pendingSaves = useRef(new Map<number, PendingSave>());
    const saveSeq = useRef(0);
    const savingRef = useRef(false);
    const dirtyRef = useRef(false);
    useEffect(() => { dirtyRef.current = dirty; }, [dirty]);

    const postToEditor = useCallback((msg: Record<string, unknown>, transfer?: Transferable[]) => {
        const win = iframeRef.current?.contentWindow;
        if (!win) return;
        win.postMessage(msg, window.location.origin, transfer ?? []);
    }, []);

    const markDirty = useCallback((next: boolean) => {
        setDirty(next);
        onDirtyStateChange?.(next);
    }, [onDirtyStateChange]);

    // Ask the editor for the current .sb3 bytes.
    const requestProjectBytes = useCallback(() => new Promise<ArrayBuffer>((resolve, reject) => {
        const requestId = ++saveSeq.current;
        pendingSaves.current.set(requestId, { resolve, reject });
        postToEditor({ type: 'scratch:save', requestId });
        window.setTimeout(() => {
            const pending = pendingSaves.current.get(requestId);
            if (!pending) return;
            pendingSaves.current.delete(requestId);
            pending.reject(new Error('timeout'));
        }, 60_000);
    }), [postToEditor]);

    const save = useCallback(async (): Promise<boolean> => {
        if (readOnly || savingRef.current) return false;
        savingRef.current = true;
        setSaving(true);
        setSaveError(null);
        try {
            const bytes = await requestProjectBytes();
            // Write path: the registry passes readOnly={isShareMode}, so a share
            // visitor never reaches save().
            await apiFetch(api.fs(`files/${fileUuid}`), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: bytes,
            });
            postToEditor({ type: 'scratch:saved' });
            markDirty(false);
            setSavedOnce(true);
            return true;
        } catch (e) {
            console.error('Scratch save failed:', e);
            setSaveError(e instanceof Error ? e.message : String(e));
            return false;
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    }, [fileUuid, markDirty, postToEditor, readOnly, requestProjectBytes]);

    // Let the overlay's unsaved-changes dialog save through us.
    useEffect(() => {
        if (!registerSaveHandler || readOnly) return;
        registerSaveHandler(save);
        return () => registerSaveHandler(null);
    }, [registerSaveHandler, readOnly, save]);

    // Fetch the project and hand it to the editor once it reports ready.
    const loadProject = useCallback(async () => {
        setStatus('loading');
        setError(null);
        try {
            const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
            const buffer = await res.arrayBuffer();
            postToEditor({ type: 'scratch:load', buffer, name: filename }, [buffer]);
        } catch (e) {
            setStatus('error');
            setError(e instanceof Error ? e.message : String(e));
        }
    }, [fileUuid, filename, postToEditor, shareToken]);

    useEffect(() => {
        const onMessage = (evt: MessageEvent) => {
            const win = iframeRef.current?.contentWindow;
            if (!win || evt.source !== win || evt.origin !== window.location.origin) return;
            const msg = evt.data;
            if (!msg || typeof msg.type !== 'string') return;
            switch (msg.type) {
                case 'scratch:ready':
                    void loadProject();
                    break;
                case 'scratch:loaded':
                    setStatus('ready');
                    markDirty(false);
                    break;
                case 'scratch:load-error':
                    setStatus('error');
                    setError(typeof msg.message === 'string' ? msg.message : null);
                    break;
                case 'scratch:changed':
                    markDirty(!!msg.changed);
                    break;
                case 'scratch:save-data': {
                    const pending = pendingSaves.current.get(msg.requestId);
                    if (pending) {
                        pendingSaves.current.delete(msg.requestId);
                        pending.resolve(msg.buffer as ArrayBuffer);
                    }
                    break;
                }
                case 'scratch:save-error': {
                    const pending = pendingSaves.current.get(msg.requestId);
                    if (pending) {
                        pendingSaves.current.delete(msg.requestId);
                        pending.reject(new Error(typeof msg.message === 'string' ? msg.message : 'save failed'));
                    }
                    break;
                }
                case 'scratch:save-shortcut':
                    if (!readOnly && dirtyRef.current) void save();
                    break;
                default:
                    break;
            }
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [loadProject, markDirty, readOnly, save]);

    const changeMode = (next: Mode) => {
        setMode(next);
        postToEditor({ type: 'scratch:mode', mode: next });
    };

    const locale = (i18n.language || 'en').toLowerCase().startsWith('ja') ? 'ja' : 'en';
    const iframeSrc = initialMode ? `${EDITOR_URL}?locale=${locale}&mode=${initialMode}` : null;

    let statusText: string;
    if (saving) statusText = t('preview.scratch.saving');
    else if (saveError) statusText = `${t('preview.scratch.saveFailed')}: ${saveError}`;
    else if (readOnly) statusText = t('preview.scratch.readOnly');
    else if (dirty) statusText = t('preview.scratch.unsaved');
    else if (savedOnce) statusText = t('preview.scratch.saved');
    else statusText = '';

    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <div className="vw-bar-tabs" style={{ display: 'flex', flexShrink: 0 }}>
                    <ViewModeTabs<Mode>
                        active={mode}
                        stretch={narrow}
                        onChange={changeMode}
                        items={[
                            { key: 'editor', label: t('preview.scratch.editor') },
                            { key: 'player', label: t('preview.scratch.player') },
                        ]}
                    />
                </div>
                {statusText && (
                    <span
                        title={statusText}
                        className="ui-text-ellipsis"
                        style={{
                            // A save failure and unsaved work are states the app
                            // is reporting about itself, so they follow the
                            // theme through the status tokens.
                            color: saveError ? 'var(--danger)' : (dirty && !saving ? 'var(--warning)' : 'var(--text-muted)'),
                            minWidth: 0,
                            flex: '1 1 auto',
                        }}
                    >
                        {statusText}
                    </span>
                )}
                {!readOnly && (
                    <div className="vw-bar-actions">
                        <button
                            type="button"
                            onClick={() => { void save(); }}
                            disabled={saving || status !== 'ready' || !dirty}
                            title={t('preview.scratch.shortcutHint')}
                            className="ui-secondary-action ui-brighten-hover"
                            style={{
                                // The fill states whether the project is dirty,
                                // so it goes in as `--action-bg`: an inline
                                // `background` would outrank the class's own
                                // :hover and leave the button unresponsive.
                                '--action-bg': dirty && !saving ? 'var(--accent-primary)' : undefined,
                                color: dirty && !saving ? 'var(--text-on-accent)' : undefined,
                                fontSize: 'var(--text-2)',
                                padding: 'var(--space-2) var(--space-5)',
                            }}
                        >
                            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                            {t('preview.scratch.save')}
                        </button>
                    </div>
                )}
            </div>

            {/* The editor is somebody else's document and renders itself as a
                white page with dark ink, so this half of the viewer is PAPER:
                `data-theme="light"` pins the subtree to the light palette
                instead of inventing a second one, which is also what keeps the
                status pane below legible over it in either app theme. */}
            <div data-theme="light" className="vw-paper" style={{ flex: 1, position: 'relative', minHeight: 0 }}>
                {iframeSrc && (
                    // no-sandbox: the bundled scratch-gui (same origin) needs storage, fullscreen, popups and downloads; it is the editor, not untrusted content. remaining.md 21.
                    <iframe
                        ref={iframeRef}
                        title={filename}
                        src={iframeSrc}
                        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 'none', display: 'block' }}
                        allow="autoplay; fullscreen; camera; microphone"
                        allowFullScreen
                    />
                )}
                {status !== 'ready' && (
                    // `.status-pane` directly rather than <StatusPane>: this one
                    // carries its own two-branch content and needs to clear the
                    // iframe, which a class cannot express.
                    <div
                        className={`status-pane status-pane--filled status-pane--overlay status-pane--stacked status-pane--padded${status === 'error' ? ' status-pane--error' : ''}`}
                        style={{ zIndex: 2 }}
                    >
                        {status === 'error' ? (
                            <>
                                <AlertCircle size={32} />
                                <span>{t('preview.scratch.loadFailed')}{error ? ` (${error})` : ''}</span>
                            </>
                        ) : (
                            <>
                                <Loader2 size={24} className="animate-spin" />
                                <span>{t('preview.scratch.loading')}</span>
                            </>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};

export default ScratchPreview;
