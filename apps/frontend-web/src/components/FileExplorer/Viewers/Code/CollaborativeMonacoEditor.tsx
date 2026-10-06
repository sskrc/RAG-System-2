import React, { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import { MonacoBinding } from 'y-monaco';
import * as Y from 'yjs';
import { MONACO_THEME } from '../Common/viewerPalette';
import { schemeOfTheme, useTheme } from '../../../../theme';
import { useTranslation } from 'react-i18next';
import { useUser } from '../../../UserContext';
import { EDITOR_FONT_SIZE_DEFAULT } from './editorShortcuts';
import {
    acquireCollabSession,
    LOCAL_ORIGIN,
    rebaseDraft,
    type CollabSession,
    type CollabStatus,
    type EditorCursorSnapshot,
} from './collabSession';
import { createNameTag, fillNameTag, peerName, remoteCursorCss } from './collabCursors';

export type TextChangeSource = 'local' | 'remote' | 'initial' | 'reset';

export interface TextChangeMeta {
    source: TextChangeSource;
    isDirty?: boolean;
    savedContent?: string;
}

interface CollaborativeMonacoEditorProps {
    value: string;
    onChange: (val: string, meta?: TextChangeMeta) => void;
    fileUuid: string;
    language: string;
    readOnly?: boolean;
    fontSize?: number;
    /** Lets the parent register its editor shortcuts on the same instance. */
    onMount?: OnMount;
    onPeerCountChange?: (count: number) => void;
}

interface MonacoPosition {
    lineNumber: number;
    column: number;
}

interface MonacoSelectionValue {
    getStartPosition: () => MonacoPosition;
    getEndPosition: () => MonacoPosition;
    getDirection?: () => number;
}

interface MonacoTextModel {
    getValue: () => string;
    setValue: (value: string) => void;
    setEOL: (sequence: number) => void;
    getValueLength: () => number;
    getPositionAt: (offset: number) => MonacoPosition;
    getOffsetAt: (position: MonacoPosition) => number;
}

interface MonacoKeyboardEvent {
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    browserEvent?: KeyboardEvent;
    preventDefault: () => void;
    stopPropagation?: () => void;
}

interface MonacoEditorInstance {
    getModel: () => MonacoTextModel | null;
    getSelection: () => MonacoSelectionValue | null;
    setSelection: (selection: unknown) => void;
    setScrollPosition?: (position: { scrollTop: number; scrollLeft: number }) => void;
    getScrollTop?: () => number;
    getScrollLeft?: () => number;
    hasTextFocus?: () => boolean;
    focus?: () => void;
    onKeyDown: (handler: (event: MonacoKeyboardEvent) => void) => { dispose: () => void };
    onDidChangeModelContent: (handler: () => void) => { dispose: () => void };
    addContentWidget: (widget: MonacoContentWidget) => void;
    layoutContentWidget: (widget: MonacoContentWidget) => void;
    removeContentWidget: (widget: MonacoContentWidget) => void;
}

interface MonacoContentWidget {
    getId: () => string;
    getDomNode: () => HTMLElement;
    getPosition: () => { position: MonacoPosition; preference: number[] } | null;
    suppressMouseDown?: boolean;
}

/** A peer's name over their caret (collabCursors.ts). */
interface RemoteNameTag {
    widget: MonacoContentWidget;
    node: HTMLDivElement;
    position: MonacoPosition | null;
}

interface MonacoApi {
    editor: {
        EndOfLineSequence: {
            CRLF: number;
            LF: number;
        };
        ContentWidgetPositionPreference: {
            ABOVE: number;
            BELOW: number;
        };
    };
    Selection: {
        createWithDirection: (
            startLineNumber: number,
            startColumn: number,
            endLineNumber: number,
            endColumn: number,
            direction: number
        ) => unknown;
    };
    SelectionDirection: {
        LTR: number;
        RTL: number;
    };
}

type MonacoBindingArgs = ConstructorParameters<typeof MonacoBinding>;
type MonacoBindingModel = MonacoBindingArgs[1];
type MonacoBindingEditors = MonacoBindingArgs[2];

const asRecord = (value: unknown): Record<string, unknown> => (
    value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
);

const hashString = (input: string) => {
    let hash = 0;
    for (let i = 0; i < input.length; i += 1) {
        hash = ((hash << 5) - hash + input.charCodeAt(i)) | 0;
    }
    return Math.abs(hash);
};

/**
 * A peer's color, derived from who they are rather than picked by the app.
 *
 * The hue IS the identity -- it is what lets two people recognise each other's
 * caret across a reload, and it is stable because the hash is -- so it is
 * CONTENT and deliberately not tokenized. Only the saturation and lightness
 * are ours: held high and mid so that whichever hue the hash lands on is still
 * legible as a two-pixel caret against the editor's ground.
 */
const colorFromId = (input: string) => {
    const hue = hashString(input) % 360;
    return `hsl(${hue} 84% 60%)`;
};

/**
 * A peer chooses its own cursor colour and sends it over awareness, and it is
 * interpolated straight into a <style> element in document.head -- so a value
 * like `red);} .anything { ... ` would inject arbitrary CSS app-wide. Only a
 * plain hex colour or the `hsl(H S% L%)` shape `colorFromId` produces is
 * allowed through; anything else falls back to a colour derived from the id.
 */
const CSS_COLOR = /^(#[0-9a-f]{3,8}|hsl\(\d{1,3} \d{1,3}% \d{1,3}%\))$/i;
const safeRemoteColor = (raw: unknown, fallbackKey: string): string => {
    const value = typeof raw === 'string' ? raw.trim() : '';
    return CSS_COLOR.test(value) ? value : colorFromId(fallbackKey);
};

/**
 * Where a peer's caret is in the model, from the relative position y-monaco
 * puts in their awareness state (the same reading y-monaco draws the caret
 * from), or null when they have no caret in this text.
 */
const remoteHeadPosition = (state: unknown, session: CollabSession, model: MonacoTextModel): MonacoPosition | null => {
    const selection = asRecord(asRecord(state).selection);
    if (selection.anchor == null || selection.head == null) return null;
    const head = Y.createAbsolutePositionFromRelativePosition(selection.head as Y.RelativePosition, session.doc);
    if (!head || head.type !== session.text) return null;
    return model.getPositionAt(head.index);
};

const CollaborativeMonacoEditor: React.FC<CollaborativeMonacoEditorProps> = ({
    value,
    onChange,
    fileUuid,
    language,
    readOnly,
    fontSize = EDITOR_FONT_SIZE_DEFAULT,
    onMount,
    onPeerCountChange,
}) => {
    const { user } = useUser();
    const { t } = useTranslation();
    // Monaco resolves its palette in JS and cannot see a custom property, so it
    // is told which side of the theme it is on rather than reading a token.
    const { theme } = useTheme();
    const clientName = user?.username?.trim() || 'Guest';
    const clientColor = useMemo(
        () => colorFromId(`${fileUuid}:${user?.uid ?? 'guest'}`),
        [fileUuid, user?.uid]
    );
    // The file whose binding was refused (PA-186, tryBindEditor). Keyed by file
    // so that opening another one starts clean. Read through the session-state
    // store below, like `status` / `isReady`, because tryBindEditor also runs
    // from the session effect.
    const bindRefusedRef = useRef<string | null>(null);

    const sessionRef = useRef<CollabSession | null>(null);
    const editorRef = useRef<MonacoEditorInstance | null>(null);
    const monacoRef = useRef<MonacoApi | null>(null);
    const bindingRef = useRef<{ destroy: () => void } | null>(null);
    const editorDisposablesRef = useRef<{ dispose: () => void }[]>([]);
    const remoteStylesRef = useRef<HTMLStyleElement | null>(null);
    const nameTagsRef = useRef(new Map<number, RemoteNameTag>());
    const typedBeforeReadyRef = useRef(false);
    // True only while the value-sync effect below calls model.setValue.
    // @monaco-editor/react reports that change through onChange like a
    // keystroke, and a "draft" made of it replaced the Y.Text on connect,
    // wiping what other participants had not saved yet (PA-107).
    const applyingValueRef = useRef(false);
    // What the editor held before anything was typed: the text at mount, or
    // the last value applied from outside. The base a draft is rebased from.
    const draftBaseRef = useRef<string | null>(null);
    const onChangeRef = useRef(onChange);
    const onPeerCountChangeRef = useRef(onPeerCountChange);
    const onMountRef = useRef(onMount);
    useEffect(() => {
        onChangeRef.current = onChange;
        onPeerCountChangeRef.current = onPeerCountChange;
        onMountRef.current = onMount;
    }, [onChange, onMount, onPeerCountChange]);

    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    // The file changed on disk under unsaved edits, and where both touched the
    // same lines the file's version was taken (PA-79). An effect event so the
    // session effect does not re-run (and rejoin) when the language changes.
    const showNotice = useEffectEvent((code: string) => {
        if (code === 'external_conflict') setErrorMessage(t('preview.collabExternalConflict'));
    });

    // `status` / `isReady` mirror flags owned by the CollabSession, so they are
    // read through useSyncExternalStore instead of being copied into state.
    // The session is acquired and released by the effect below, so that effect
    // forwards the session's 'status' / 'ready' events -- and its own
    // attach/detach of sessionRef -- to the store subscribers.
    const sessionStateListenersRef = useRef(new Set<() => void>());
    const notifySessionStateChange = useCallback(() => {
        sessionStateListenersRef.current.forEach((listener) => listener());
    }, []);
    const subscribeToSessionState = useCallback((onStoreChange: () => void) => {
        const listeners = sessionStateListenersRef.current;
        listeners.add(onStoreChange);
        return () => {
            listeners.delete(onStoreChange);
        };
    }, []);
    const getStatusSnapshot = useCallback(
        (): CollabStatus => sessionRef.current?.getStatus() ?? 'connecting',
        []
    );
    const getReadySnapshot = useCallback(() => sessionRef.current?.isReady() ?? false, []);
    const status = useSyncExternalStore(subscribeToSessionState, getStatusSnapshot);
    const isReady = useSyncExternalStore(subscribeToSessionState, getReadySnapshot);
    const getBindRefusedSnapshot = useCallback(() => bindRefusedRef.current === fileUuid, [fileUuid]);
    const bindRefused = useSyncExternalStore(subscribeToSessionState, getBindRefusedSnapshot);
    const editorOptions = useMemo(() => ({
        readOnly: readOnly || bindRefused || status === 'revoked',
        fontSize,
        minimap: { enabled: true },
        scrollBeyondLastLine: false,
        smoothScrolling: false,
        automaticLayout: true,
        fontFamily: 'var(--font-mono)',
        padding: { top: 16, bottom: 16 },
        fixedOverflowWidgets: true,
        scrollbar: {
            vertical: 'hidden' as const,
            horizontal: 'hidden' as const,
            useShadows: false,
            alwaysConsumeMouseWheel: true,
            verticalScrollbarSize: 0,
            horizontalScrollbarSize: 0,
            ignoreHorizontalScrollbarInContentHeight: true,
        },
    }), [readOnly, bindRefused, status, fontSize]);

    const emitChange = useCallback((content: string, source: TextChangeSource) => {
        const session = sessionRef.current;
        onChangeRef.current(content, {
            source,
            savedContent: session?.getSavedContent() ?? undefined,
            isDirty: session ? session.isDirty() : undefined,
        });
    }, []);

    const captureEditorCursor = useCallback((): EditorCursorSnapshot | null => {
        const editor = editorRef.current;
        const model = editor?.getModel?.();
        const selection = editor?.getSelection?.();
        if (!editor || !model || !selection) return null;

        return {
            startOffset: model.getOffsetAt(selection.getStartPosition()),
            endOffset: model.getOffsetAt(selection.getEndPosition()),
            direction: selection.getDirection?.(),
            scrollTop: editor.getScrollTop?.(),
            scrollLeft: editor.getScrollLeft?.(),
            hadTextFocus: editor.hasTextFocus?.(),
        };
    }, []);

    const restoreEditorCursor = useCallback((snapshot: EditorCursorSnapshot) => {
        const restore = () => {
            const editor = editorRef.current;
            const monaco = monacoRef.current;
            const model = editor?.getModel?.();
            if (!editor || !monaco || !model) return;

            const maxOffset = model.getValueLength();
            const startOffset = Math.min(Math.max(snapshot.startOffset, 0), maxOffset);
            const endOffset = Math.min(Math.max(snapshot.endOffset, 0), maxOffset);
            const start = model.getPositionAt(startOffset);
            const end = model.getPositionAt(endOffset);
            const direction = snapshot.direction ?? monaco.SelectionDirection.LTR;

            editor.setSelection(monaco.Selection.createWithDirection(
                start.lineNumber,
                start.column,
                end.lineNumber,
                end.column,
                direction
            ));
            editor.setScrollPosition?.({
                scrollTop: snapshot.scrollTop ?? editor.getScrollTop?.() ?? 0,
                scrollLeft: snapshot.scrollLeft ?? editor.getScrollLeft?.() ?? 0,
            });
            if (snapshot.hadTextFocus) editor.focus?.();
        };

        restore();
        window.requestAnimationFrame(restore);
    }, []);

    const removeNameTags = useCallback(() => {
        const editor = editorRef.current;
        nameTagsRef.current.forEach((tag) => editor?.removeContentWidget(tag.widget));
        nameTagsRef.current.clear();
    }, []);

    // Each peer's name, as text in a content widget over their caret
    // (collabCursors.ts). Runs on every awareness change and every edit, which
    // is when y-monaco moves the carets too.
    const renderNameTags = useCallback(() => {
        const session = sessionRef.current;
        const editor = editorRef.current;
        const monaco = monacoRef.current;
        const model = editor?.getModel?.();
        if (!session || !editor || !monaco || !model || !bindingRef.current) {
            removeNameTags();
            return;
        }
        const { ABOVE, BELOW } = monaco.editor.ContentWidgetPositionPreference;
        const tags = nameTagsRef.current;
        const shown = new Set<number>();
        (session.awareness.getStates() as Map<number, unknown>).forEach((state, clientKey) => {
            if (clientKey === session.doc.clientID) return;
            const position = remoteHeadPosition(state, session, model);
            if (!position) return;
            shown.add(clientKey);
            const userInfo = asRecord(asRecord(state).user);
            const name = peerName(state, clientKey);
            let tag = tags.get(clientKey);
            if (!tag) {
                const node = createNameTag(document);
                const created: RemoteNameTag = {
                    node,
                    position,
                    widget: {
                        getId: () => `collab-name-${clientKey}`,
                        getDomNode: () => node,
                        getPosition: () => (created.position
                            ? { position: created.position, preference: [ABOVE, BELOW] }
                            : null),
                        suppressMouseDown: true,
                    },
                };
                tag = created;
                tags.set(clientKey, created);
                fillNameTag(node, name, safeRemoteColor(userInfo.color, String(clientKey)));
                editor.addContentWidget(created.widget);
                return;
            }
            fillNameTag(tag.node, name, safeRemoteColor(userInfo.color, String(clientKey)));
            tag.position = position;
            editor.layoutContentWidget(tag.widget);
        });
        tags.forEach((tag, clientKey) => {
            if (shown.has(clientKey)) return;
            editor.removeContentWidget(tag.widget);
            tags.delete(clientKey);
        });
    }, [removeNameTags]);

    const updateRemoteCursorStyles = useCallback(() => {
        const session = sessionRef.current;
        if (!session) return;

        // Only the caret and the selection are CSS, from the allowlisted
        // colour; the name is never written into a stylesheet
        // (security-review-2026-10-06.md SR-78). The rules go into
        // document.head, not into a sandboxed frame.
        const states = session.awareness.getStates() as Map<number, unknown>;
        const entries: string[] = [];
        states.forEach((state, clientKey) => {
            if (clientKey === session.doc.clientID) return;
            const userInfo = asRecord(asRecord(state).user);
            entries.push(remoteCursorCss(clientKey, safeRemoteColor(userInfo.color, String(clientKey))));
        });

        if (!remoteStylesRef.current) {
            remoteStylesRef.current = document.createElement('style');
            remoteStylesRef.current.setAttribute('data-collab-cursors', fileUuid);
            document.head.appendChild(remoteStylesRef.current);
        }
        remoteStylesRef.current.textContent = entries.join('\n');
        renderNameTags();
    }, [fileUuid, renderNameTags]);

    const setLocalUserState = useCallback(() => {
        const session = sessionRef.current;
        if (!session) return;
        session.awareness.setLocalStateField('user', {
            name: clientName,
            color: clientColor,
            uid: user?.uid ?? null,
            clientId: session.clientId,
        });
    }, [clientColor, clientName, user?.uid]);

    const unbindEditor = useCallback(() => {
        const session = sessionRef.current;
        editorDisposablesRef.current.forEach((item) => {
            try { item.dispose(); } catch { /* ignore dispose errors */ }
        });
        editorDisposablesRef.current = [];
        if (bindingRef.current) {
            if (session) {
                const cursor = captureEditorCursor();
                if (cursor) session.lastCursor = cursor;
                session.undoManager.removeTrackedOrigin(bindingRef.current);
            }
            try { bindingRef.current.destroy(); } catch { /* ignore */ }
            bindingRef.current = null;
        }
        removeNameTags();
    }, [captureEditorCursor, removeNameTags]);

    const tryBindEditor = useCallback(() => {
        if (bindingRef.current || bindRefusedRef.current === fileUuid) return;
        const session = sessionRef.current;
        const editor = editorRef.current;
        const monaco = monacoRef.current;
        const model = editor?.getModel?.();
        if (!session || !session.isReady() || !editor || !monaco || !model) return;

        // Preserve anything typed while the session was still connecting, as
        // an edit on top of what the session holds (PA-316): other people's
        // unsaved edits made meanwhile stay where they do not overlap.
        if (typedBeforeReadyRef.current) {
            const draft = model.getValue();
            const remote = session.text.toString();
            if (draft !== remote) {
                const edit = rebaseDraft(draftBaseRef.current ?? remote, draft, remote);
                session.doc.transact(() => {
                    if (edit.remove > 0) session.text.delete(edit.index, edit.remove);
                    if (edit.insert) session.text.insert(edit.index, edit.insert);
                }, LOCAL_ORIGIN);
            }
            typedBeforeReadyRef.current = false;
        }

        const content = session.text.toString();
        model.setEOL(content.includes('\r\n')
            ? monaco.editor.EndOfLineSequence.CRLF
            : monaco.editor.EndOfLineSequence.LF);

        setLocalUserState();

        const binding = new MonacoBinding(
            session.text,
            model as unknown as MonacoBindingModel,
            new Set([editor]) as unknown as MonacoBindingEditors,
            session.awareness
        );
        // PA-186: y-monaco maps offsets one to one, so the model and the Y.Text
        // must hold the same string. Monaco strips a BOM and unifies line
        // endings; the server does the same before the text becomes the Y.Doc
        // (editor_collab.rs `EditorText`). If they still differ, every keystroke
        // would land somewhere else in the saved document than on screen, so
        // the binding is refused and the editor stays read-only.
        if (model.getValue() !== session.text.toString()) {
            binding.destroy();
            bindRefusedRef.current = fileUuid;
            notifySessionStateChange();
            return;
        }
        bindingRef.current = binding;
        session.undoManager.addTrackedOrigin(binding);

        const disposeKeyDown = editor.onKeyDown((e: MonacoKeyboardEvent) => {
            const undoManager = sessionRef.current?.undoManager;
            if (!undoManager) return;
            const isMeta = e.ctrlKey || e.metaKey;
            if (!isMeta) return;
            const key = String(e.browserEvent?.key || '').toLowerCase();
            if (key === 'z') {
                e.preventDefault();
                e.stopPropagation?.();
                if (e.shiftKey) undoManager.redo();
                else undoManager.undo();
            } else if (key === 'y') {
                e.preventDefault();
                e.stopPropagation?.();
                undoManager.redo();
            }
        });
        editorDisposablesRef.current.push(disposeKeyDown);
        // An edit moves the carets; y-monaco redraws its own decorations then.
        editorDisposablesRef.current.push(editor.onDidChangeModelContent(renderNameTags));

        const cursor = session.lastCursor;
        session.lastCursor = null;
        if (cursor) restoreEditorCursor(cursor);

        updateRemoteCursorStyles();
    }, [fileUuid, notifySessionStateChange, renderNameTags, restoreEditorCursor, setLocalUserState, updateRemoteCursorStyles]);

    useEffect(() => {
        if (readOnly) return undefined;

        const session = acquireCollabSession(fileUuid);
        sessionRef.current = session;
        typedBeforeReadyRef.current = false;
        notifySessionStateChange();

        const unsubscribers = [
            session.on('content', ({ content, source }) => emitChange(content, source)),
            session.on('saved', () => emitChange(session.getContent(), 'remote')),
            session.on('ready', () => {
                notifySessionStateChange();
                tryBindEditor();
            }),
            session.on('status', notifySessionStateChange),
            session.on('error', (message) => setErrorMessage(message)),
            session.on('notice', showNotice),
            session.on('peers', (count) => {
                onPeerCountChangeRef.current?.(count);
                updateRemoteCursorStyles();
            }),
        ];

        if (session.isReady()) {
            emitChange(session.getContent(), 'initial');
            tryBindEditor();
        }
        onPeerCountChangeRef.current?.(session.getPeerCount());

        return () => {
            unbindEditor();
            unsubscribers.forEach((unsubscribe) => unsubscribe());
            if (remoteStylesRef.current) {
                remoteStylesRef.current.remove();
                remoteStylesRef.current = null;
            }
            sessionRef.current = null;
            notifySessionStateChange();
            onPeerCountChangeRef.current?.(1);
            session.release();
        };
    }, [emitChange, fileUuid, notifySessionStateChange, readOnly, tryBindEditor, unbindEditor, updateRemoteCursorStyles]);

    useEffect(() => {
        if (!sessionRef.current) return;
        setLocalUserState();
    }, [setLocalUserState, isReady]);

    useEffect(() => {
        if (!errorMessage) return;
        const timer = window.setTimeout(() => setErrorMessage(null), 3000);
        return () => window.clearTimeout(timer);
    }, [errorMessage]);

    // Keep the editor in sync with externally loaded content while the
    // session has not delivered its first snapshot yet.
    useEffect(() => {
        if (bindingRef.current || sessionRef.current?.isReady()) return;
        if (typedBeforeReadyRef.current) return;
        const model = editorRef.current?.getModel?.();
        if (model && model.getValue() !== value) {
            applyingValueRef.current = true;
            try {
                model.setValue(value);
            } finally {
                applyingValueRef.current = false;
            }
            draftBaseRef.current = model.getValue();
        }
    }, [value]);

    const handleMount: OnMount = useCallback((editor, monaco) => {
        editorRef.current = editor as unknown as MonacoEditorInstance;
        monacoRef.current = monaco as unknown as MonacoApi;
        draftBaseRef.current = editor.getModel()?.getValue() ?? null;
        tryBindEditor();
        onMountRef.current?.(editor, monaco);
    }, [tryBindEditor]);

    const handleEditorChange = useCallback((val: string | undefined) => {
        if (bindingRef.current || sessionRef.current?.isReady()) return;
        if (applyingValueRef.current) return;
        typedBeforeReadyRef.current = true;
        emitChange(val || '', 'local');
    }, [emitChange]);

    const statusLabel = readOnly || status === 'connected'
        ? null
        : status === 'refused'
            ? t('preview.collabUnavailable')
            : status === 'revoked'
                ? t('preview.collabRevoked')
            : (status === 'connecting' && !isReady
                ? t('preview.collabConnecting')
                : t('preview.collabReconnecting'));

    return (
        <div style={{ position: 'relative', width: '100%', height: '100%' }}>
            <Editor
                height="100%"
                language={language}
                theme={MONACO_THEME[schemeOfTheme(theme)]}
                defaultValue={value}
                onMount={handleMount}
                onChange={handleEditorChange}
                options={editorOptions}
            />
            {(statusLabel || errorMessage || bindRefused) && (
                <div style={{
                    position: 'absolute',
                    right: 14,
                    bottom: 14,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-end',
                    gap: 'var(--space-3)',
                    pointerEvents: 'none',
                }}>
                    {/* These two are the app reporting on its own connection,
                        not a badge over the user's pixels, so they are chrome
                        and follow the theme: `--panel-strong` is the opaque
                        plate the editor's text cannot bleed through, and the
                        tint is the ordinary warning / danger pair. A reader
                        could reasonably argue for `--on-media-*` here instead,
                        since the plate does sit on the editing surface -- but
                        that family has no warning or danger member, and
                        inventing the two reds by hand is what this pass is
                        removing. */}
                    {bindRefused && (
                        <div style={{
                            padding: 'var(--space-3) var(--space-4)',
                            borderRadius: 'var(--radius-1)',
                            background: 'var(--panel-strong)',
                            border: '1px solid var(--warning-border)',
                            color: 'var(--warning)',
                            fontSize: 'var(--text-2)',
                        }}>
                            {t('preview.collabBindRefused')}
                        </div>
                    )}
                    {statusLabel && (
                        <div style={{
                            padding: 'var(--space-3) var(--space-4)',
                            borderRadius: 'var(--radius-1)',
                            background: 'var(--panel-strong)',
                            border: '1px solid var(--warning-border)',
                            color: 'var(--warning)',
                            fontSize: 'var(--text-2)',
                        }}>
                            {statusLabel}
                        </div>
                    )}
                    {errorMessage && (
                        <div style={{
                            padding: 'var(--space-3) var(--space-4)',
                            borderRadius: 'var(--radius-1)',
                            background: 'var(--panel-strong)',
                            border: '1px solid var(--danger-border)',
                            color: 'var(--danger)',
                            fontSize: 'var(--text-2)',
                        }}>
                            {errorMessage}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default CollaborativeMonacoEditor;
