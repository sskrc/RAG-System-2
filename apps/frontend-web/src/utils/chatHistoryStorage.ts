export const CHAT_HISTORY_COOKIE_NAME = 'rag-chat-history-v1';
export const CHAT_HISTORY_COOKIE_MAX_PARTS = 12;
export const CHAT_HISTORY_COOKIE_PART_SIZE = 3500;
export const CHAT_HISTORY_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 90;

export interface ChunkedCookieEncoding {
    encoding: 'plain' | 'gzip';
    parts: string[];
}

const getCookieAttributeSuffix = (maxAgeSeconds?: number) => {
    const attributes = ['path=/', 'samesite=lax'];
    if (typeof maxAgeSeconds === 'number') {
        attributes.unshift(`max-age=${maxAgeSeconds}`);
    }
    if (typeof location !== 'undefined' && location.protocol === 'https:') {
        attributes.push('secure');
    }
    return attributes.join('; ');
};

const setCookieValue = (name: string, value: string, maxAgeSeconds: number) => {
    if (typeof document === 'undefined') return;
    document.cookie = `${name}=${value}; ${getCookieAttributeSuffix(maxAgeSeconds)}`;
};

const deleteCookieValue = (name: string) => {
    if (typeof document === 'undefined') return;
    document.cookie = `${name}=; ${getCookieAttributeSuffix(0)}`;
};

const readCookieValue = (name: string) => {
    if (typeof document === 'undefined') return null;
    const prefix = `${name}=`;
    for (const entry of document.cookie.split(';')) {
        const cookie = entry.trim();
        if (cookie.startsWith(prefix)) {
            return cookie.slice(prefix.length);
        }
    }
    return null;
};

const splitIntoChunks = (value: string, chunkSize: number) => {
    if (!value) return [];
    const chunks: string[] = [];
    for (let index = 0; index < value.length; index += chunkSize) {
        chunks.push(value.slice(index, index + chunkSize));
    }
    return chunks;
};

const base64UrlEncode = (bytes: Uint8Array) => {
    let binary = '';
    const chunkSize = 0x8000;
    for (let index = 0; index < bytes.length; index += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
    }
    return btoa(binary)
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');
};

const base64UrlDecode = (value: string) => {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
};

const encodeUtf8Bytes = async (value: string) => {
    const input = new TextEncoder().encode(value);
    if (typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined') {
        return { encoding: 'plain' as const, bytes: input };
    }

    const compressed = new Blob([value]).stream().pipeThrough(new CompressionStream('gzip'));
    return {
        encoding: 'gzip' as const,
        bytes: new Uint8Array(await new Response(compressed).arrayBuffer()),
    };
};

const decodeUtf8Bytes = async (bytes: Uint8Array, encoding: ChunkedCookieEncoding['encoding']) => {
    if (encoding === 'gzip') {
        if (typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined') {
            return null;
        }
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const decompressed = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
        return new Response(decompressed).text();
    }

    return new TextDecoder().decode(bytes);
};

const getMetaCookieName = (baseName: string) => `${baseName}.meta`;
const getPartCookieName = (baseName: string, index: number) => `${baseName}.${index}`;

const parseMetaCookie = (value: string | null) => {
    if (!value) return null;
    const [encoding, partsText] = value.split(':');
    const parts = Number(partsText);
    if ((encoding !== 'plain' && encoding !== 'gzip') || !Number.isInteger(parts) || parts < 0) {
        return null;
    }
    return { encoding, parts } as const;
};

export const clearChunkedCookieValue = (baseName: string) => {
    deleteCookieValue(getMetaCookieName(baseName));
    for (let index = 0; index < CHAT_HISTORY_COOKIE_MAX_PARTS; index += 1) {
        deleteCookieValue(getPartCookieName(baseName, index));
    }
};

export const encodeChunkedCookieValue = async (value: string): Promise<ChunkedCookieEncoding> => {
    const encoded = await encodeUtf8Bytes(value);
    return {
        encoding: encoded.encoding,
        parts: splitIntoChunks(base64UrlEncode(encoded.bytes), CHAT_HISTORY_COOKIE_PART_SIZE),
    };
};

export const writeChunkedCookieValue = (baseName: string, encoding: ChunkedCookieEncoding) => {
    if (typeof document === 'undefined') return false;
    if (encoding.parts.length > CHAT_HISTORY_COOKIE_MAX_PARTS) return false;

    const metaCookieName = getMetaCookieName(baseName);
    const previousMeta = parseMetaCookie(readCookieValue(metaCookieName));

    encoding.parts.forEach((part, index) => {
        setCookieValue(getPartCookieName(baseName, index), part, CHAT_HISTORY_COOKIE_MAX_AGE_SECONDS);
    });
    setCookieValue(metaCookieName, `${encoding.encoding}:${encoding.parts.length}`, CHAT_HISTORY_COOKIE_MAX_AGE_SECONDS);

    const cleanupLimit = Math.max(previousMeta?.parts ?? 0, CHAT_HISTORY_COOKIE_MAX_PARTS);
    for (let index = encoding.parts.length; index < cleanupLimit; index += 1) {
        deleteCookieValue(getPartCookieName(baseName, index));
    }

    return true;
};

export const loadChunkedCookieValue = async (baseName: string) => {
    const metaCookieName = getMetaCookieName(baseName);
    const meta = parseMetaCookie(readCookieValue(metaCookieName));
    if (!meta) return null;
    if (meta.parts > CHAT_HISTORY_COOKIE_MAX_PARTS) {
        clearChunkedCookieValue(baseName);
        return null;
    }

    const parts: string[] = [];
    for (let index = 0; index < meta.parts; index += 1) {
        const part = readCookieValue(getPartCookieName(baseName, index));
        if (part === null) {
            clearChunkedCookieValue(baseName);
            return null;
        }
        parts.push(part);
    }

    const encoded = parts.join('');
    const bytes = base64UrlDecode(encoded);
    const value = await decodeUtf8Bytes(bytes, meta.encoding);
    if (value === null) {
        clearChunkedCookieValue(baseName);
        return null;
    }

    return value;
};
