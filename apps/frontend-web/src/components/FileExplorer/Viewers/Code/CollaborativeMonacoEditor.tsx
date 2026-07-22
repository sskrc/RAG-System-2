import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import * as Y from 'yjs';
import { MonacoBinding } from 'y-monaco';
import * as awarenessProtocol from 'y-protocols/awareness';
import { useUser } from '../../../UserContext';

const COLLAB_TEXT_NAME = 'monaco';
const COLLAB_REMOTE_TTL_MS = 30_000;
const COLLAB_DOC_FLUSH_DELAY_MS = 16;
const COLLAB_AWARENESS_FLUSH_DELAY_MS = 80;
const COLLAB_BASE_YDOC_CLIENT_ID = 1;
const COLLAB_MAX_YDOC_CLIENT_ID = 0x7fffffff;
const REMOTE_ORIGIN = { source: 'remote' };
const SEED_ORIGIN = 'seed';
const LOCAL_DRAFT_ORIGIN = 'local-draft';

export type TextChangeSource = 'local' | 'remote' | 'initial' | 'reset';

export interface TextChangeMeta {
    source: TextChangeSource;
    isDirty?: boolean;
    savedContent?: string;
}

interface CollabSnapshotPayload {
    type: 'snapshot';
    content: string;
    doc_updates: string[];
    awareness_updates: string[];
    dirty: boolean;
}

interface CollabDocUpdatePayload {
    type: 'doc_update';
    client_id?: string;
    updates: string[];
}

interface CollabAwarenessUpdatePayload {
    type: 'awareness_update';
    client_id?: string;
    update: string;
}

interface CollabResetPayload {
    type: 'reset';
    content: string;
    reason: string;
}

interface CollabErrorPayload {
    type: 'error';
    message?: string;
}

type CollabServerMessage =
    | CollabSnapshotPayload
    | CollabDocUpdatePayload
    | CollabAwarenessUpdatePayload
    | CollabResetPayload
    | CollabErrorPayload;

interface EditorCursorSnapshot {
    startOffset: number;
    endOffset: number;
    direction?: number;
    scrollTop?: number;
    scrollLeft?: number;
    hadTextFocus?: boolean;
}

interface CollaborativeMonacoEditorProps {
    value: string;
    onChange: (val: string, meta?: TextChangeMeta) => void;
    fileUuid: string;
    language: string;
    readOnly?: boolean;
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
}

interface MonacoApi {
    editor: {
        EndOfLineSequence: {
            CRLF: number;
            LF: number;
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

interface DestroyableBinding {
    destroy: () => void;
}

interface AwarenessMetaCarrier {
    meta?: Map<number, { lastUpdated: number }>;
}

const asRecord = (value: unknown): Record<string, unknown> => (
    value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
);

const createClientId = () => {
    const cryptoObj = globalThis.crypto;
    if (typeof cryptoObj?.randomUUID === 'function') {
        return cryptoObj.randomUUID();
    }

    if (typeof cryptoObj?.getRandomValues === 'function') {
        const bytes = new Uint8Array(16);
        cryptoObj.getRandomValues(bytes);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'));
        return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
    }

    return `client-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

const createYDocClientId = () => {
    const cryptoObj = globalThis.crypto;
    if (typeof cryptoObj?.getRandomValues === 'function') {
        const values = new Uint32Array(1);
        cryptoObj.getRandomValues(values);
        return 2 + (values[0] % (COLLAB_MAX_YDOC_CLIENT_ID - 1));
    }
    return 2 + Math.floor(Math.random() * (COLLAB_MAX_YDOC_CLIENT_ID - 1));
};

const hashString = (input: string) => {
    let hash = 0;
    for (let i = 0; i < input.length; i += 1) {
        hash = ((hash << 5) - hash + input.charCodeAt(i)) | 0;
    }
    return Math.abs(hash);
};

const colorFromId = (input: string) => {
    const hue = hashString(input) % 360;
    return `hsl(${hue} 84% 60%)`;
};

const base64FromBytes = (bytes: Uint8Array) => {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
};

const bytesFromBase64 = (encoded: string) => Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));

const collabWebSocketUrl = (fileUuid: string, clientId: string) => {
    const url = new URL(
        `/api/fs/files/${encodeURIComponent(fileUuid)}/editor/ws?client_id=${encodeURIComponent(clientId)}`,
        window.location.href
    );
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return url.toString();
};

const escapeCssContent = (value: string) => value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, ' ')
    .replace(/\r/g, ' ');

const replaceYText = (ytext: Y.Text, value: string) => {
    ytext.delete(0, ytext.length);
    if (value) ytext.insert(0, value);
};

const CollaborativeMonacoEditor: React.FC<CollaborativeMonacoEditorProps> = ({
    value,
    onChange,
    fileUuid,
    language,
    readOnly,
    onPeerCountChange,
}) => {
    const { user } = useUser();
    const clientId = useMemo(() => createClientId(), []);
    const ydocClientIdRef = useRef(createYDocClientId());
    const clientName = user?.username?.trim() || 'Guest';
    const clientColor = useMemo(() => colorFromId(`${clientId}:${user?.uid ?? 'guest'}`), [clientId, user?.uid]);
    const editorOptions = useMemo(() => ({
        readOnly,
        fontSize: 14,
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
    }), [readOnly]);

    const editorRef = useRef<MonacoEditorInstance | null>(null);
    const monacoRef = useRef<MonacoApi | null>(null);
    const ydocRef = useRef<Y.Doc | null>(null);
    const ytextRef = useRef<Y.Text | null>(null);
    const awarenessRef = useRef<awarenessProtocol.Awareness | null>(null);
    const websocketRef = useRef<WebSocket | null>(null);
    const bindingRef = useRef<DestroyableBinding | null>(null);
    const undoManagerRef = useRef<Y.UndoManager | null>(null);
    const editorDisposablesRef = useRef<{ dispose: () => void }[]>([]);
    const awarenessDisposersRef = useRef<(() => void)[]>([]);
    const docFlushTimerRef = useRef<number | null>(null);
    const awarenessFlushTimerRef = useRef<number | null>(null);
    const remoteStylesRef = useRef<HTMLStyleElement | null>(null);
    const pendingDocUpdatesRef = useRef<string[]>([]);
    const pendingCursorRestoreRef = useRef<EditorCursorSnapshot | null>(null);
    const preConnectContentRef = useRef<string | null>(null);
    const savedContentRef = useRef(value);
    const isSnapshotReadyRef = useRef(false);
    const [isSnapshotReady, setIsSnapshotReady] = useState(false);
    const [connectError, setConnectError] = useState<string | null>(null);

    const emitContentChange = useCallback((nextValue: string, source: TextChangeSource) => {
        const savedContent = savedContentRef.current;
        onChange(nextValue, {
            source,
            savedContent,
            isDirty: nextValue !== savedContent,
        });
    }, [onChange]);

    const sendWsMessage = useCallback((payload: unknown) => {
        const socket = websocketRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) return false;
        socket.send(JSON.stringify(payload));
        return true;
    }, []);

    const flushPendingDocUpdates = useCallback(() => {
        if (docFlushTimerRef.current !== null) {
            window.clearTimeout(docFlushTimerRef.current);
            docFlushTimerRef.current = null;
        }

        const updates = pendingDocUpdatesRef.current.splice(0, pendingDocUpdatesRef.current.length);
        if (updates.length === 0) return;

        if (!sendWsMessage({ type: 'doc_update', updates })) {
            pendingDocUpdatesRef.current = [...updates, ...pendingDocUpdatesRef.current];
        }
    }, [sendWsMessage]);

    const queueDocUpdate = useCallback((update: Uint8Array) => {
        pendingDocUpdatesRef.current.push(base64FromBytes(update));
        if (docFlushTimerRef.current !== null) return;
        docFlushTimerRef.current = window.setTimeout(flushPendingDocUpdates, COLLAB_DOC_FLUSH_DELAY_MS);
    }, [flushPendingDocUpdates]);

    const sendAwarenessUpdate = useCallback((awareness = awarenessRef.current) => {
        if (!awareness) return;
        const encoded = awarenessProtocol.encodeAwarenessUpdate(awareness, [awareness.clientID]);
        sendWsMessage({
            type: 'awareness_update',
            update: base64FromBytes(encoded),
        });
    }, [sendWsMessage]);

    const queueAwarenessUpdate = useCallback(() => {
        if (awarenessFlushTimerRef.current !== null) {
            window.clearTimeout(awarenessFlushTimerRef.current);
        }
        awarenessFlushTimerRef.current = window.setTimeout(() => {
            awarenessFlushTimerRef.current = null;
            sendAwarenessUpdate();
        }, COLLAB_AWARENESS_FLUSH_DELAY_MS);
    }, [sendAwarenessUpdate]);

    const updatePeerCountAndStyles = useCallback(() => {
        const awareness = awarenessRef.current;
        const ydoc = ydocRef.current;
        if (!awareness || !ydoc) return;

        const states = awareness.getStates() as Map<number, unknown>;
        const metaMap = (awareness as awarenessProtocol.Awareness & AwarenessMetaCarrier).meta;
        const now = Date.now();
        const activeRemoteStates = Array.from(states.entries()).filter(([clientKey]) => {
            if (clientKey === ydoc.clientID) return false;
            const meta = metaMap?.get(clientKey);
            if (!meta?.lastUpdated) return true;
            return now - meta.lastUpdated <= COLLAB_REMOTE_TTL_MS;
        });

        onPeerCountChange?.(activeRemoteStates.length + 1);

        const entries = activeRemoteStates.map(([clientKey, state]) => {
            const stateRecord = asRecord(state);
            const userInfo = asRecord(stateRecord.user);
            const remoteBaseName = String(userInfo.name || userInfo.username || `Client ${clientKey}`).trim();
            const remoteColor = String(userInfo.color || colorFromId(String(clientKey)));
            const escapedName = escapeCssContent(remoteBaseName);
            return `
.yRemoteSelection-${clientKey} {
  background-color: color-mix(in srgb, ${remoteColor} 24%, transparent) !important;
  border-radius: 2px;
}
.yRemoteSelectionHead-${clientKey} {
  position: relative;
  display: inline-block;
  width: 0;
  min-width: 0;
  height: 1.35em;
  margin-left: -1px;
  border-left: 2px solid ${remoteColor};
  vertical-align: text-top;
  box-shadow: 0 0 0 1px color-mix(in srgb, ${remoteColor} 35%, transparent);
  z-index: 8;
}
.yRemoteSelectionHead-${clientKey}::after {
  content: "${escapedName}";
  position: absolute;
  left: 0;
  top: -1.8em;
  transform: translateX(-2px);
  padding: 3px 7px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.92);
  border: 1px solid ${remoteColor};
  color: white;
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  pointer-events: none;
  z-index: 10;
  box-shadow: 0 12px 24px rgba(0, 0, 0, 0.35);
}`;
        });

        if (!remoteStylesRef.current) {
            remoteStylesRef.current = document.createElement('style');
            remoteStylesRef.current.setAttribute('data-collab-cursors', fileUuid);
            document.head.appendChild(remoteStylesRef.current);
        }
        remoteStylesRef.current.textContent = entries.join('\n');
    }, [fileUuid, onPeerCountChange]);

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

    const setLocalUserState = useCallback((awareness: awarenessProtocol.Awareness) => {
        awareness.setLocalStateField('user', {
            name: clientName,
            color: clientColor,
            uid: user?.uid ?? null,
            clientId,
        });
    }, [clientColor, clientId, clientName, user?.uid]);

    const publishCurrentSelection = useCallback(() => {
        const editor = editorRef.current;
        const monaco = monacoRef.current;
        const model = editor?.getModel?.();
        const ytext = ytextRef.current;
        const awareness = awarenessRef.current;
        const selection = editor?.getSelection?.();
        if (!editor || !monaco || !model || !ytext || !awareness || !selection) return;

        let anchor = model.getOffsetAt(selection.getStartPosition());
        let head = model.getOffsetAt(selection.getEndPosition());
        if (selection.getDirection?.() === monaco.SelectionDirection.RTL) {
            [anchor, head] = [head, anchor];
        }
        awareness.setLocalStateField('selection', {
            anchor: Y.createRelativePositionFromTypeIndex(ytext, anchor),
            head: Y.createRelativePositionFromTypeIndex(ytext, head),
        });
    }, []);

    const clearEditorBindings = useCallback(() => {
        editorDisposablesRef.current.forEach((item) => {
            try { item.dispose(); } catch { /* ignore dispose errors */ }
        });
        editorDisposablesRef.current = [];
        bindingRef.current?.destroy();
        bindingRef.current = null;
        undoManagerRef.current?.destroy();
        undoManagerRef.current = null;
    }, []);

    const detachCollabSession = useCallback((clearEditor = false) => {
        if (docFlushTimerRef.current !== null) {
            window.clearTimeout(docFlushTimerRef.current);
            docFlushTimerRef.current = null;
        }
        if (awarenessFlushTimerRef.current !== null) {
            window.clearTimeout(awarenessFlushTimerRef.current);
            awarenessFlushTimerRef.current = null;
        }
        if (remoteStylesRef.current) {
            remoteStylesRef.current.remove();
            remoteStylesRef.current = null;
        }
        clearEditorBindings();
        awarenessDisposersRef.current.forEach((dispose) => {
            try { dispose(); } catch { /* ignore dispose errors */ }
        });
        awarenessDisposersRef.current = [];
        pendingCursorRestoreRef.current = null;
        const awareness = awarenessRef.current;
        if (awareness?.getLocalState()) {
            awareness.setLocalState(null);
            sendAwarenessUpdate(awareness);
        }
        awareness?.destroy();
        awarenessRef.current = null;
        ydocRef.current?.destroy();
        ydocRef.current = null;
        ytextRef.current = null;
        pendingDocUpdatesRef.current = [];
        preConnectContentRef.current = null;
        isSnapshotReadyRef.current = false;
        setIsSnapshotReady(false);
        onPeerCountChange?.(1);

        if (clearEditor) {
            editorRef.current = null;
            monacoRef.current = null;
        }
    }, [clearEditorBindings, onPeerCountChange, sendAwarenessUpdate]);

    const attachCollabToMountedEditor = useCallback(() => {
        if (bindingRef.current) return;

        const editor = editorRef.current;
        const monaco = monacoRef.current;
        const ytext = ytextRef.current;
        const awareness = awarenessRef.current;
        const model = editor?.getModel?.();
        if (!editor || !monaco || !ytext || !awareness || !model) return;

        const ytextValue = ytext.toString();
        model.setEOL(ytextValue.includes('\r\n')
            ? monaco.editor.EndOfLineSequence.CRLF
            : monaco.editor.EndOfLineSequence.LF);

        setLocalUserState(awareness);

        const binding = new MonacoBinding(
            ytext,
            model as unknown as MonacoBindingModel,
            new Set([editor]) as unknown as MonacoBindingEditors,
            awareness
        );
        bindingRef.current = binding;

        undoManagerRef.current = new Y.UndoManager(ytext, {
            trackedOrigins: new Set([binding]),
        });

        const disposeKeyDown = editor.onKeyDown((e: MonacoKeyboardEvent) => {
            if (!undoManagerRef.current) return;
            const isMeta = e.ctrlKey || e.metaKey;
            if (!isMeta) return;
            const key = String(e.browserEvent?.key || '').toLowerCase();
            if (key === 'z') {
                e.preventDefault();
                e.stopPropagation?.();
                if (e.shiftKey) undoManagerRef.current.redo();
                else undoManagerRef.current.undo();
            } else if (key === 'y') {
                e.preventDefault();
                e.stopPropagation?.();
                undoManagerRef.current.redo();
            }
        });
        editorDisposablesRef.current.push(disposeKeyDown);

        publishCurrentSelection();
        const cursorToRestore = pendingCursorRestoreRef.current;
        pendingCursorRestoreRef.current = null;
        if (cursorToRestore) {
            restoreEditorCursor(cursorToRestore);
        }

        queueAwarenessUpdate();
        updatePeerCountAndStyles();
    }, [publishCurrentSelection, queueAwarenessUpdate, restoreEditorCursor, setLocalUserState, updatePeerCountAndStyles]);

    const applyRemoteDocUpdates = useCallback((updates: string[], sourceClientId?: string) => {
        if (sourceClientId && sourceClientId === clientId) return;
        const ydoc = ydocRef.current;
        const ytext = ytextRef.current;
        if (!ydoc || !ytext || updates.length === 0) return;

        updates.forEach((encodedUpdate) => {
            Y.applyUpdate(ydoc, bytesFromBase64(encodedUpdate), REMOTE_ORIGIN);
        });
        emitContentChange(ytext.toString(), 'remote');
    }, [clientId, emitContentChange]);

    const applyRemoteAwarenessUpdate = useCallback((encodedUpdate: string, sourceClientId?: string) => {
        if (sourceClientId && sourceClientId === clientId) return;
        const awareness = awarenessRef.current;
        if (!awareness) return;
        awarenessProtocol.applyAwarenessUpdate(awareness, bytesFromBase64(encodedUpdate), REMOTE_ORIGIN);
        updatePeerCountAndStyles();
    }, [clientId, updatePeerCountAndStyles]);

    const initializeSessionFromSnapshot = useCallback((
        snapshot: CollabSnapshotPayload,
        source: TextChangeSource = 'initial',
        cursorToRestore: EditorCursorSnapshot | null = null
    ) => {
        const localDraftBeforeReset = preConnectContentRef.current;
        detachCollabSession(false);
        pendingCursorRestoreRef.current = cursorToRestore;
        savedContentRef.current = snapshot.content;

        const ydoc = new Y.Doc();
        ydoc.clientID = COLLAB_BASE_YDOC_CLIENT_ID;
        const ytext = ydoc.getText(COLLAB_TEXT_NAME);
        ydoc.transact(() => {
            replaceYText(ytext, snapshot.content || '');
        }, SEED_ORIGIN);

        snapshot.doc_updates.forEach((update) => {
            Y.applyUpdate(ydoc, bytesFromBase64(update), REMOTE_ORIGIN);
        });

        ydoc.clientID = ydocClientIdRef.current;
        ydocRef.current = ydoc;
        ytextRef.current = ytext;

        const awareness = new awarenessProtocol.Awareness(ydoc);
        awarenessRef.current = awareness;

        const handleLocalAwarenessUpdate = (
            changes: { added: number[]; updated: number[]; removed: number[] },
            origin: unknown
        ) => {
            if (origin !== 'local') return;
            const changedClients = [...changes.added, ...changes.updated, ...changes.removed];
            if (!changedClients.includes(awareness.clientID)) return;
            queueAwarenessUpdate();
        };
        const handleAwarenessChange = () => updatePeerCountAndStyles();
        awareness.on('update', handleLocalAwarenessUpdate);
        awareness.on('change', handleAwarenessChange);
        awarenessDisposersRef.current = [
            () => awareness.off('update', handleLocalAwarenessUpdate),
            () => awareness.off('change', handleAwarenessChange),
        ];

        snapshot.awareness_updates.forEach((update) => {
            awarenessProtocol.applyAwarenessUpdate(awareness, bytesFromBase64(update), REMOTE_ORIGIN);
        });

        const handleDocUpdate = (update: Uint8Array, origin: unknown) => {
            if (origin === REMOTE_ORIGIN || origin === SEED_ORIGIN) return;
            queueDocUpdate(update);
            emitContentChange(ytext.toString(), 'local');
        };
        ydoc.on('update', handleDocUpdate);
        awarenessDisposersRef.current.push(() => ydoc.off('update', handleDocUpdate));

        setLocalUserState(awareness);

        const localDraft = localDraftBeforeReset;
        preConnectContentRef.current = null;
        const appliedLocalDraft = localDraft !== null && localDraft !== ytext.toString();
        if (appliedLocalDraft) {
            ydoc.transact(() => {
                replaceYText(ytext, localDraft);
            }, LOCAL_DRAFT_ORIGIN);
        }

        pendingDocUpdatesRef.current = appliedLocalDraft ? pendingDocUpdatesRef.current : [];
        isSnapshotReadyRef.current = true;
        setConnectError(null);
        setIsSnapshotReady(true);

        if (!appliedLocalDraft) {
            emitContentChange(ytext.toString(), source);
        }
        attachCollabToMountedEditor();
        updatePeerCountAndStyles();
        flushPendingDocUpdates();
    }, [attachCollabToMountedEditor, detachCollabSession, emitContentChange, flushPendingDocUpdates, queueAwarenessUpdate, queueDocUpdate, setLocalUserState, updatePeerCountAndStyles]);

    const applyRemoteReset = useCallback((content: string) => {
        const cursorToRestore = captureEditorCursor();
        initializeSessionFromSnapshot({
            type: 'snapshot',
            content,
            doc_updates: [],
            awareness_updates: [],
            dirty: false,
        }, 'reset', cursorToRestore);
    }, [captureEditorCursor, initializeSessionFromSnapshot]);

    useEffect(() => {
        if (readOnly) {
            return () => undefined;
        }

        let closedByCleanup = false;
        const socket = new WebSocket(collabWebSocketUrl(fileUuid, clientId));
        websocketRef.current = socket;

        socket.onopen = () => {
            flushPendingDocUpdates();
            sendAwarenessUpdate();
        };

        socket.onmessage = (event) => {
            try {
                const parsed = JSON.parse(String(event.data || '{}')) as CollabServerMessage;
                switch (parsed.type) {
                    case 'snapshot':
                        initializeSessionFromSnapshot(parsed);
                        break;
                    case 'doc_update':
                        applyRemoteDocUpdates(parsed.updates, parsed.client_id);
                        break;
                    case 'awareness_update':
                        applyRemoteAwarenessUpdate(parsed.update, parsed.client_id);
                        break;
                    case 'reset':
                        applyRemoteReset(parsed.content || '');
                        break;
                    case 'error':
                        setConnectError(parsed.message || 'Collaborative editor error');
                        break;
                    default:
                        break;
                }
            } catch (err) {
                console.error('Failed to parse collaborative websocket message:', err);
            }
        };

        socket.onerror = () => {
            setConnectError(isSnapshotReadyRef.current ? 'Connection lost' : 'Collaborative editor unavailable');
            onPeerCountChange?.(1);
        };

        socket.onclose = () => {
            if (websocketRef.current === socket) {
                websocketRef.current = null;
            }
            if (!closedByCleanup) {
                setConnectError(isSnapshotReadyRef.current ? 'Connection lost' : 'Collaborative editor unavailable');
                onPeerCountChange?.(1);
            }
        };

        return () => {
            closedByCleanup = true;
            flushPendingDocUpdates();
            detachCollabSession(false);
            if (websocketRef.current === socket) {
                websocketRef.current = null;
            }
            socket.close();
        };
    }, [applyRemoteAwarenessUpdate, applyRemoteDocUpdates, applyRemoteReset, clientId, detachCollabSession, fileUuid, flushPendingDocUpdates, initializeSessionFromSnapshot, onPeerCountChange, readOnly, sendAwarenessUpdate]);

    useEffect(() => () => {
        flushPendingDocUpdates();
        detachCollabSession(true);
    }, [detachCollabSession, flushPendingDocUpdates]);

    useEffect(() => {
        if (!isSnapshotReady) return;
        updatePeerCountAndStyles();
    }, [isSnapshotReady, updatePeerCountAndStyles]);

    useEffect(() => {
        if (!connectError) return;
        const timer = window.setTimeout(() => setConnectError(null), 3000);
        return () => window.clearTimeout(timer);
    }, [connectError]);

    useEffect(() => {
        if (bindingRef.current || isSnapshotReadyRef.current) return;
        if (preConnectContentRef.current === null) {
            savedContentRef.current = value;
        }
        const model = editorRef.current?.getModel?.();
        if (model && model.getValue() !== value) {
            model.setValue(value);
        }
    }, [value]);

    const handleMount: OnMount = useCallback((editor, monaco) => {
        editorRef.current = editor as unknown as MonacoEditorInstance;
        monacoRef.current = monaco as unknown as MonacoApi;
        attachCollabToMountedEditor();
    }, [attachCollabToMountedEditor]);

    const handleEditorChange = useCallback((val: string | undefined) => {
        if (bindingRef.current || isSnapshotReadyRef.current) return;
        const nextValue = val || '';
        preConnectContentRef.current = nextValue;
        emitContentChange(nextValue, 'local');
    }, [emitContentChange]);

    return (
        <div style={{ position: 'relative', width: '100%', height: '100%' }}>
            <Editor
                height="100%"
                language={language}
                theme="vs-dark"
                defaultValue={value}
                onMount={handleMount}
                onChange={handleEditorChange}
                options={editorOptions}
            />
            {connectError && (
                <div style={{
                    position: 'absolute',
                    right: 14,
                    bottom: 14,
                    padding: '6px 10px',
                    borderRadius: 6,
                    background: 'rgba(15, 23, 42, 0.9)',
                    border: '1px solid rgba(248, 113, 113, 0.65)',
                    color: '#fecaca',
                    fontSize: 12,
                    pointerEvents: 'none',
                }}>
                    {connectError}
                </div>
            )}
        </div>
    );
};

export default CollaborativeMonacoEditor;
