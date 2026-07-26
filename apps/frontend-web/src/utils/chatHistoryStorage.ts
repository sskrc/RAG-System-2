// Chat history persistence backed by IndexedDB.
//
// The history used to be chunked into cookies, but cookies ride on every
// HTTP request; a long chat inflated request headers past upstream proxy
// limits (Collabora hangs on >8KB headers). IndexedDB keeps the history
// browser-local without ever touching the wire.

const DB_NAME = 'rag-ai-chat';
const DB_VERSION = 1;
const STORE_NAME = 'chat-history';
const HISTORY_KEY = 'default';

const openDatabase = (): Promise<IDBDatabase | null> => {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    return new Promise((resolve) => {
        let request: IDBOpenDBRequest;
        try {
            request = indexedDB.open(DB_NAME, DB_VERSION);
        } catch {
            resolve(null);
            return;
        }
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME);
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
    });
};

const withStore = async <T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> => {
    const db = await openDatabase();
    if (!db) return null;
    try {
        return await new Promise<T | null>((resolve) => {
            let request: IDBRequest<T>;
            try {
                const transaction = db.transaction(STORE_NAME, mode);
                transaction.onabort = () => resolve(null);
                request = run(transaction.objectStore(STORE_NAME));
            } catch {
                resolve(null);
                return;
            }
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => resolve(null);
        });
    } finally {
        db.close();
    }
};

/** Persists the serialized chat history. Returns false when storage failed. */
export const saveChatHistory = async (payload: string): Promise<boolean> => {
    const result = await withStore('readwrite', (store) => store.put(payload, HISTORY_KEY));
    return result !== null;
};

/** Loads the serialized chat history, or null when absent/unavailable. */
export const loadChatHistory = async (): Promise<string | null> => {
    const value = await withStore('readonly', (store) => store.get(HISTORY_KEY));
    return typeof value === 'string' ? value : null;
};

export const clearChatHistory = async (): Promise<void> => {
    await withStore('readwrite', (store) => store.delete(HISTORY_KEY));
};
