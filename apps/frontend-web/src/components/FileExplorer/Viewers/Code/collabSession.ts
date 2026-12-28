import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import { apiFetchOptional, apiUrl, routes } from '../../../../lib/api';
import { randomUUID } from '../../../../utils/randomId';

/**
 * Collaborative editing session manager.
 *
 * Sessions live outside of React: one Y.Doc / Awareness / WebSocket per file
 * UUID, shared by every component that binds to it and kept alive across
 * editor remounts (view-mode switches, overlay navigation, quick reopen).
 * The server is the authority for document state — on (re)connect it sends a
 * single merged snapshot update instead of an ever-growing update log, and the
 * client answers with a minimal diff of anything the server is missing.
 */

const COLLAB_TEXT_NAME = 'monaco';
const DOC_FLUSH_DELAY_MS = 16;
const AWARENESS_FLUSH_DELAY_MS = 80;
const RECONNECT_BASE_DELAY_MS = 500;
const RECONNECT_MAX_DELAY_MS = 15_000;
/** How long an unreferenced session (its doc, undo history, cursor and socket)
 *  is kept alive so remounts and quick reopens resume instantly. */
const SESSION_DESTROY_GRACE_MS = 60_000;
const REMOTE_TTL_MS = 30_000;

const REMOTE_ORIGIN = { source: 'remote' };
export const LOCAL_ORIGIN = { source: 'local' };
/** Edits that move this doc onto a new server session. Sent to the server
 *  like local ones, but not undoable: they are not something the user typed. */
const RESET_ORIGIN = { source: 'reset' };

/**
 * The one edit that turns `from` into `to`: everything between their common
 * prefix and common suffix. Never splits a surrogate pair.
 */
export const plainTextSplice = (from: string, to: string): { index: number; remove: number; insert: string } => {
    let start = 0;
    while (start < from.length && start < to.length && from[start] === to[start]) start += 1;
    if (start > 0 && isHighSurrogate(from.charCodeAt(start - 1))) start -= 1;
    let endFrom = from.length;
    let endTo = to.length;
    while (endFrom > start && endTo > start && from[endFrom - 1] === to[endTo - 1]) {
        endFrom -= 1;
        endTo -= 1;
    }
    if (endFrom < from.length && isLowSurrogate(from.charCodeAt(endFrom))) {
        endFrom += 1;
        endTo += 1;
    }
    return { index: start, remove: endFrom - start, insert: to.slice(start, endTo) };
};

/**
 * A draft typed before the session was ready, as one edit to what the session
 * holds now (PA-316). `base` is the text the editor opened with, `draft` what
 * it shows, `remote` the session's text. The draft used to replace `remote`
 * wholesale, so another participant's unsaved edit made meanwhile was lost.
 * Where the two changes do not overlap, the draft's change is moved onto
 * `remote`; where they do, the draft still wins, as before.
 */
export const rebaseDraft = (
    base: string,
    draft: string,
    remote: string,
): { index: number; remove: number; insert: string } => {
    if (remote === base) return plainTextSplice(base, draft);
    const mine = plainTextSplice(base, draft);
    if (mine.remove === 0 && mine.insert === '') return { index: 0, remove: 0, insert: '' };
    const theirs = plainTextSplice(base, remote);
    if (mine.index + mine.remove <= theirs.index) return mine;
    if (theirs.index + theirs.remove <= mine.index) {
        return { ...mine, index: mine.index + theirs.insert.length - theirs.remove };
    }
    return plainTextSplice(remote, draft);
};

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * Move `doc` onto a server session it did not grow from.
 *
 * A new session (the backend restarted, or every client stayed away past the
 * server's grace) rebuilt its document from the file, so its text is made of
 * different Yjs items than ours even where the characters match. A CRDT merge
 * keeps both, which doubled the text on screen, and the diff sent back
 * doubled the server's copy too, one save away from the file. So our items
 * go, the server's come in, and what this editor was showing is laid back on
 * top as one plain edit, which carries over anything not yet saved.
 */
export const adoptServerDocument = (doc: Y.Doc, text: Y.Text, serverUpdate: Uint8Array): void => {
    const shown = text.toString();
    doc.transact(() => {
        text.delete(0, text.length);
    }, RESET_ORIGIN);
    Y.applyUpdate(doc, serverUpdate, REMOTE_ORIGIN);
    const splice = plainTextSplice(text.toString(), shown);
    if (splice.remove === 0 && splice.insert.length === 0) return;
    doc.transact(() => {
        if (splice.remove > 0) text.delete(splice.index, splice.remove);
        if (splice.insert.length > 0) text.insert(splice.index, splice.insert);
    }, RESET_ORIGIN);
};

/**
 * `refused`: the server will not open a session for this file (too large,
 * not UTF-8, not text - close code 4400). No reconnecting; the editor edits
 * on its own and saves through the plain PUT (PA-82).
 * `revoked`: the user may no longer write the file - its ACL changed, or it
 * was deleted (close code 4403, security-review-fixes-2026-10-06.md SR-52). No
 * reconnecting either; the editor turns read-only.
 */
export type CollabStatus = 'connecting' | 'connected' | 'offline' | 'refused' | 'revoked';

/** editor_collab/socket.rs `COLLAB_REFUSED_CLOSE_CODE`. */
const COLLAB_REFUSED_CLOSE_CODE = 4400;
/** editor_collab/socket.rs `COLLAB_REVOKED_CLOSE_CODE`. */
const COLLAB_REVOKED_CLOSE_CODE = 4403;
export type CollabContentSource = 'initial' | 'local' | 'remote';

export interface EditorCursorSnapshot {
    startOffset: number;
    endOffset: number;
    direction?: number;
    scrollTop?: number;
    scrollLeft?: number;
    hadTextFocus?: boolean;
}

interface CollabServerSnapshot {
    type: 'snapshot';
    /** Which server session this is; a new one means a new document lineage. */
    session_id?: string;
    update: string;
    state_vector?: string;
    awareness?: string[];
    dirty?: boolean;
}

interface CollabServerDocUpdate {
    type: 'doc_update';
    client_id?: string;
    updates: string[];
}

interface CollabServerAwarenessUpdate {
    type: 'awareness_update';
    client_id?: string;
    update: string;
}

interface CollabServerSaved {
    type: 'saved';
    content: string;
}

interface CollabServerError {
    type: 'error';
    message?: string;
}

/** Something to tell the user, by code; the wording is the client's (PA-79). */
interface CollabServerNotice {
    type: 'notice';
    code: string;
}

type CollabServerMessage =
    | CollabServerSnapshot
    | CollabServerDocUpdate
    | CollabServerAwarenessUpdate
    | CollabServerSaved
    | CollabServerError
    | CollabServerNotice;

interface CollabSessionEventMap {
    content: { content: string; source: CollabContentSource };
    status: CollabStatus;
    ready: void;
    saved: string;
    peers: number;
    error: string;
    /** `external_conflict`: see editor_collab/mod.rs `CollabBroadcastEvent::Notice`. */
    notice: string;
}

type Listener<T> = (payload: T) => void;

interface AwarenessMetaCarrier {
    meta?: Map<number, { lastUpdated: number }>;
}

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
        // Collaborative editing is authenticated-only; there is no public share
        // equivalent of the editor socket.
        apiUrl(routes.fileEditorSocket, { uuid: fileUuid }, { query: { client_id: clientId } }),
        window.location.href
    );
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return url.toString();
};

export class CollabSession {
    readonly fileUuid: string;
    readonly clientId = randomUUID();
    readonly doc = new Y.Doc();
    readonly text: Y.Text;
    readonly awareness: awarenessProtocol.Awareness;
    readonly undoManager: Y.UndoManager;

    /** Last cursor/scroll state a bound editor left behind, restored on rebind. */
    lastCursor: EditorCursorSnapshot | null = null;

    private refs = 0;
    private destroyed = false;
    private destroyTimer: number | null = null;

    private socket: WebSocket | null = null;
    private reconnectTimer: number | null = null;
    private reconnectAttempts = 0;
    private statusValue: CollabStatus = 'connecting';
    private readyValue = false;

    private savedContentValue: string | null = null;
    /** The server session this doc is in step with. */
    private serverSessionId: string | null = null;
    private pendingUpdates: Uint8Array[] = [];
    private docFlushTimer: number | null = null;
    private awarenessFlushTimer: number | null = null;

    private listeners = new Map<keyof CollabSessionEventMap, Set<Listener<never>>>();
    private readonly handleOnline = () => {
        if (this.statusValue === 'offline') this.connectNow();
    };
    private readonly handleBeforeUnload = () => {
        this.flushDocUpdates();
    };

    constructor(fileUuid: string) {
        this.fileUuid = fileUuid;
        this.text = this.doc.getText(COLLAB_TEXT_NAME);
        this.awareness = new awarenessProtocol.Awareness(this.doc);
        this.undoManager = new Y.UndoManager(this.text, {
            trackedOrigins: new Set([LOCAL_ORIGIN]),
        });

        this.doc.on('update', (update: Uint8Array, origin: unknown) => {
            if (origin === REMOTE_ORIGIN) {
                this.emit('content', { content: this.text.toString(), source: 'remote' });
                return;
            }
            this.pendingUpdates.push(update);
            this.scheduleDocFlush();
            this.emit('content', { content: this.text.toString(), source: 'local' });
        });

        this.awareness.on('update', (
            changes: { added: number[]; updated: number[]; removed: number[] },
            origin: unknown
        ) => {
            if (origin !== 'local') return;
            const changed = [...changes.added, ...changes.updated, ...changes.removed];
            if (!changed.includes(this.awareness.clientID)) return;
            this.scheduleAwarenessFlush();
        });
        this.awareness.on('change', () => {
            this.emit('peers', this.getPeerCount());
        });

        window.addEventListener('online', this.handleOnline);
        window.addEventListener('beforeunload', this.handleBeforeUnload);
        this.connectNow();
    }

    // ---- Public state accessors -------------------------------------------

    getContent(): string {
        return this.text.toString();
    }

    getStatus(): CollabStatus {
        return this.statusValue;
    }

    isReady(): boolean {
        return this.readyValue;
    }

    /** Content currently persisted on disk, when known. */
    getSavedContent(): string | null {
        return this.savedContentValue;
    }

    isDirty(): boolean {
        if (this.savedContentValue === null) return true;
        return this.text.toString() !== this.savedContentValue;
    }

    /**
     * The editors holding this document, this one included. Without a
     * connection it is alone: the others keep their carets here for a while,
     * but none of them has what is typed now, and closing took it for held
     * and did not ask (feature-gaps-2026-12-28.md 22).
     */
    getPeerCount(): number {
        if (this.statusValue !== 'connected') return 1;
        const states = this.awareness.getStates() as Map<number, unknown>;
        const metaMap = (this.awareness as awarenessProtocol.Awareness & AwarenessMetaCarrier).meta;
        const now = Date.now();
        let remote = 0;
        states.forEach((_, clientKey) => {
            if (clientKey === this.doc.clientID) return;
            const meta = metaMap?.get(clientKey);
            if (meta?.lastUpdated && now - meta.lastUpdated > REMOTE_TTL_MS) return;
            remote += 1;
        });
        return remote + 1;
    }

    // ---- Events -----------------------------------------------------------

    on<K extends keyof CollabSessionEventMap>(
        event: K,
        listener: Listener<CollabSessionEventMap[K]>
    ): () => void {
        let set = this.listeners.get(event);
        if (!set) {
            set = new Set();
            this.listeners.set(event, set);
        }
        set.add(listener as Listener<never>);
        return () => {
            set?.delete(listener as Listener<never>);
        };
    }

    private emit<K extends keyof CollabSessionEventMap>(event: K, payload: CollabSessionEventMap[K]) {
        this.listeners.get(event)?.forEach((listener) => {
            try {
                (listener as Listener<CollabSessionEventMap[K]>)(payload);
            } catch (err) {
                console.error('Collab session listener failed:', err);
            }
        });
    }

    // ---- Lifecycle --------------------------------------------------------

    retain(): void {
        this.refs += 1;
        if (this.destroyTimer !== null) {
            window.clearTimeout(this.destroyTimer);
            this.destroyTimer = null;
        }
    }

    release(): void {
        this.refs = Math.max(0, this.refs - 1);
        if (this.refs > 0 || this.destroyed) return;
        this.destroyTimer = window.setTimeout(() => {
            this.destroyTimer = null;
            if (this.refs === 0) this.destroy();
        }, SESSION_DESTROY_GRACE_MS);
    }

    private destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        sessions.delete(this.fileUuid);

        window.removeEventListener('online', this.handleOnline);
        window.removeEventListener('beforeunload', this.handleBeforeUnload);
        if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
        if (this.docFlushTimer !== null) window.clearTimeout(this.docFlushTimer);
        if (this.awarenessFlushTimer !== null) window.clearTimeout(this.awarenessFlushTimer);

        this.flushDocUpdates();
        if (this.awareness.getLocalState()) {
            this.awareness.setLocalState(null);
            this.sendAwarenessNow();
        }

        const socket = this.socket;
        this.socket = null;
        socket?.close();

        this.undoManager.destroy();
        this.awareness.destroy();
        this.doc.destroy();
        this.listeners.clear();
    }

    // ---- Networking -------------------------------------------------------

    private connectNow(): void {
        if (this.destroyed) return;
        if (this.reconnectTimer !== null) {
            window.clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
            return;
        }

        this.setStatus('connecting');
        const socket = new WebSocket(collabWebSocketUrl(this.fileUuid, this.clientId));
        this.socket = socket;

        socket.onmessage = (event) => {
            if (this.socket !== socket) return;
            try {
                const parsed = JSON.parse(String(event.data || '{}')) as CollabServerMessage;
                this.handleServerMessage(parsed);
            } catch (err) {
                console.error('Failed to parse collaborative message:', err);
            }
        };

        socket.onclose = (event) => {
            if (this.socket !== socket || this.destroyed) return;
            this.socket = null;
            if (event.code === COLLAB_REFUSED_CLOSE_CODE) {
                this.setStatus('refused');
                return;
            }
            if (event.code === COLLAB_REVOKED_CLOSE_CODE) {
                this.setStatus('revoked');
                return;
            }
            this.setStatus('offline');
            this.scheduleReconnect();
        };
    }

    private scheduleReconnect(): void {
        if (this.destroyed || this.reconnectTimer !== null) return;
        this.reconnectAttempts += 1;
        const exponential = RECONNECT_BASE_DELAY_MS * 2 ** Math.min(this.reconnectAttempts - 1, 5);
        const delay = Math.min(RECONNECT_MAX_DELAY_MS, exponential) * (0.75 + Math.random() * 0.5);
        this.reconnectTimer = window.setTimeout(() => {
            this.reconnectTimer = null;
            this.connectNow();
        }, delay);
    }

    private setStatus(status: CollabStatus): void {
        if (this.statusValue === status) return;
        this.statusValue = status;
        this.emit('status', status);
        this.emit('peers', this.getPeerCount());
    }

    private sendMessage(payload: unknown): boolean {
        const socket = this.socket;
        if (!socket || socket.readyState !== WebSocket.OPEN) return false;
        socket.send(JSON.stringify(payload));
        return true;
    }

    private handleServerMessage(message: CollabServerMessage): void {
        switch (message.type) {
            case 'snapshot':
                this.handleSnapshot(message);
                break;
            case 'doc_update':
                if (message.client_id === this.clientId) break;
                message.updates?.forEach((encoded) => {
                    Y.applyUpdate(this.doc, bytesFromBase64(encoded), REMOTE_ORIGIN);
                });
                break;
            case 'awareness_update':
                if (message.client_id === this.clientId) break;
                awarenessProtocol.applyAwarenessUpdate(this.awareness, bytesFromBase64(message.update), REMOTE_ORIGIN);
                break;
            case 'saved':
                this.savedContentValue = message.content;
                this.emit('saved', message.content);
                break;
            case 'error':
                this.emit('error', message.message || 'Collaborative editor error');
                break;
            case 'notice':
                this.emit('notice', message.code);
                break;
            default:
                break;
        }
    }

    private handleSnapshot(snapshot: CollabServerSnapshot): void {
        const lineageChanged = this.serverSessionId !== null
            && typeof snapshot.session_id === 'string'
            && snapshot.session_id !== this.serverSessionId;
        if (lineageChanged) {
            adoptServerDocument(this.doc, this.text, bytesFromBase64(snapshot.update));
            // Undo steps point at the items that just went away.
            this.undoManager.clear();
        } else {
            // Applying the full server state is a CRDT merge: local pending
            // edits and undo history survive, missing remote edits are filled in.
            Y.applyUpdate(this.doc, bytesFromBase64(snapshot.update), REMOTE_ORIGIN);
        }
        if (typeof snapshot.session_id === 'string') this.serverSessionId = snapshot.session_id;
        snapshot.awareness?.forEach((encoded) => {
            awarenessProtocol.applyAwarenessUpdate(this.awareness, bytesFromBase64(encoded), REMOTE_ORIGIN);
        });

        // Anything the server is missing (offline edits, updates queued while
        // disconnected) is sent back as one minimal diff.
        this.pendingUpdates = [];
        if (snapshot.state_vector) {
            const diff = Y.encodeStateAsUpdate(this.doc, bytesFromBase64(snapshot.state_vector));
            if (diff.length > 2) {
                this.sendMessage({ type: 'doc_update', updates: [base64FromBytes(diff)] });
            }
        }

        if (!this.readyValue) {
            this.readyValue = true;
            this.savedContentValue = snapshot.dirty ? null : this.text.toString();
            this.emit('ready', undefined);
            this.emit('content', { content: this.text.toString(), source: 'initial' });
        }

        this.reconnectAttempts = 0;
        this.setStatus('connected');
        this.sendAwarenessNow();
    }

    // ---- Outgoing batching --------------------------------------------------

    private scheduleDocFlush(): void {
        if (this.docFlushTimer !== null) return;
        this.docFlushTimer = window.setTimeout(() => {
            this.docFlushTimer = null;
            this.flushDocUpdates();
        }, DOC_FLUSH_DELAY_MS);
    }

    private flushDocUpdates(): void {
        if (this.pendingUpdates.length === 0) return;
        const socket = this.socket;
        if (!socket || socket.readyState !== WebSocket.OPEN || !this.readyValue) {
            // Keep pending; the state-vector diff on reconnect covers them.
            return;
        }
        const updates = this.pendingUpdates;
        this.pendingUpdates = [];
        const merged = updates.length > 1 ? Y.mergeUpdates(updates) : updates[0];
        this.sendMessage({ type: 'doc_update', updates: [base64FromBytes(merged)] });
    }

    private scheduleAwarenessFlush(): void {
        if (this.awarenessFlushTimer !== null) return;
        this.awarenessFlushTimer = window.setTimeout(() => {
            this.awarenessFlushTimer = null;
            this.sendAwarenessNow();
        }, AWARENESS_FLUSH_DELAY_MS);
    }

    private sendAwarenessNow(): void {
        const encoded = awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.awareness.clientID]);
        this.sendMessage({ type: 'awareness_update', update: base64FromBytes(encoded) });
    }

    // ---- Persistence ------------------------------------------------------

    /** Saves the live server-side document to disk. */
    async save(): Promise<boolean> {
        this.flushDocUpdates();
        // Same as the socket above: an authenticated-only write path.
        const response = await apiFetchOptional(apiUrl(routes.fileEditorSave, { uuid: this.fileUuid }), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify(collabSaveRequest(this.doc, this.clientId, this.serverSessionId)),
        });
        if (!response) return false;
        try {
            const data = await response.json();
            if (typeof data?.content === 'string') {
                this.savedContentValue = data.content;
                this.emit('saved', data.content);
            }
        } catch {
            // Body is informational only.
        }
        return true;
    }
}

/**
 * The body of `editor/save`. The server writes its own document, so a save
 * made while the socket is down - or while the last doc_update is still in
 * flight behind the request - used to leave this client's newest edits out of
 * the file and still show "saved" (PA-217). The whole local state goes along
 * and is merged first; the server refuses it (409) when it is not for the
 * session it has now, because merging two lineages doubles the text (PA-33).
 * Before the first snapshot there is no session to name, and nothing to send.
 */
export const collabSaveRequest = (doc: Y.Doc, clientId: string, serverSessionId: string | null) =>
    serverSessionId
        ? {
            client_id: clientId,
            session_id: serverSessionId,
            update: base64FromBytes(Y.encodeStateAsUpdate(doc)),
        }
        : { client_id: clientId };

const sessions = new Map<string, CollabSession>();

/**
 * Returns the (possibly shared) live session for a file. Callers must call
 * `release()` on the returned session when done with it.
 */
export const acquireCollabSession = (fileUuid: string): CollabSession => {
    let session = sessions.get(fileUuid);
    if (!session) {
        session = new CollabSession(fileUuid);
        sessions.set(fileUuid, session);
    }
    session.retain();
    return session;
};

/**
 * Saves through the active collaborative session when one exists.
 * Returns false when the file has no live session (caller should fall back).
 */
export const saveCollabDocument = async (fileUuid: string): Promise<boolean> => {
    const session = sessions.get(fileUuid);
    // A refused file has no server session to save; the caller's PUT does it.
    if (!session || session.getStatus() === 'refused') return false;
    return session.save();
};
