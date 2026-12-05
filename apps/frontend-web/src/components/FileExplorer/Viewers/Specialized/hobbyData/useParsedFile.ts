import { useEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { apiFetch } from '../../../../../lib/api';
import { useFileUrls } from '../../Common/ShareContext';

// Fetch a file's bytes once and parse them with a module-level parser. The
// parsers signal what went wrong with `new Error('<code>')` (empty, format,
// large), which `errorMessage` turns into the viewer's own words.

export type ParsedState<T> =
    | { status: 'loading' }
    | { status: 'error'; code: string; message: string }
    | { status: 'ready'; data: T; bytes: Uint8Array };

interface Props {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

/** Bigger files are refused rather than read whole onto the main thread. */
const MAX_FILE_BYTES = 96 * 1024 * 1024;

export function useParsedFile<T>(
    { fileUuid, filename, shareToken, shareParentUuid }: Props,
    parse: (bytes: Uint8Array, filename: string) => T,
): ParsedState<T> {
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const url = urls.contentUrl(fileUuid);
    const [loaded, setLoaded] = useState<{ url: string; bytes: Uint8Array | null; error: string }>({ url: '', bytes: null, error: '' });

    useEffect(() => {
        const controller = new AbortController();
        (async () => {
            try {
                const res = await apiFetch(url, { signal: controller.signal });
                const declared = Number(res.headers.get('content-length') ?? 0);
                if (declared > MAX_FILE_BYTES) throw new Error('large');
                const bytes = new Uint8Array(await res.arrayBuffer());
                if (bytes.length > MAX_FILE_BYTES) throw new Error('large');
                if (!controller.signal.aborted) setLoaded({ url, bytes, error: '' });
            } catch (e) {
                if (!controller.signal.aborted) setLoaded({ url, bytes: null, error: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => controller.abort();
    }, [url]);

    return useMemo((): ParsedState<T> => {
        if (loaded.url !== url) return { status: 'loading' };
        if (!loaded.bytes) return { status: 'error', code: loaded.error, message: loaded.error };
        try {
            return { status: 'ready', data: parse(loaded.bytes, filename), bytes: loaded.bytes };
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            return { status: 'error', code: message, message };
        }
    }, [loaded, url, parse, filename]);
}

const KNOWN_ERRORS = new Set(['empty', 'format', 'large']);

export function errorMessage(t: TFunction, code: string, message: string): string {
    return KNOWN_ERRORS.has(code) ? t(`preview.hobbyData.errors.${code}`) : message;
}
