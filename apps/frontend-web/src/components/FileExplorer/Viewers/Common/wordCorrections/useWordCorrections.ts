import { useCallback, useEffect, useState } from 'react';
import { apiFetch, apiFetchOptional, apiUrl, routes } from '../../../../../lib/api';

/** What a file's correction is, and whether the user may make one (`api::word_corrections`). */
export interface WordCorrections {
    /** `outdated`: made on an earlier content of the file, and not in use. */
    state: 'none' | 'in_use' | 'outdated';
    /** Whether the outdated one may be used for the file as it is now. */
    reusable: boolean;
    editable: boolean;
}

/** One edit: what stands at `at` (through the chunk `through`) says `text` from now on. */
export interface WordEdit {
    at: string;
    through?: number;
    /** What was shown there; the server refuses the edit (409) when it is no longer that. */
    was: string;
    text: string;
}

const NONE: WordCorrections = { state: 'none', reusable: false, editable: false };

/**
 * The corrections of a file's transcript or of a picture's text, asked for
 * once `enabled`. A file the user has no say in (a share, a file outside the
 * explorer) answers nothing, and is not editable. The changes reject when
 * they fail; the caller reads the words again after one that went through.
 */
export const useWordCorrections = (fileUuid: string, enabled: boolean) => {
    const [held, setHeld] = useState<{ fileUuid: string; corrections: WordCorrections } | null>(null);
    const known = held?.fileUuid === fileUuid;

    useEffect(() => {
        if (!enabled || !fileUuid || known) return;
        const controller = new AbortController();
        void (async () => {
            try {
                const response = await apiFetchOptional(apiUrl(routes.fileCorrections, { uuid: fileUuid }), { signal: controller.signal });
                const corrections = response ? (await response.json()) as WordCorrections : NONE;
                if (!controller.signal.aborted) setHeld({ fileUuid, corrections });
            } catch (error) {
                if (!controller.signal.aborted) console.error('Failed to read the corrections of a file:', error);
            }
        })();
        return () => controller.abort();
    }, [enabled, fileUuid, known]);

    const change = useCallback(async (url: string, init: RequestInit) => {
        const response = await apiFetch(url, init);
        setHeld({ fileUuid, corrections: (await response.json()) as WordCorrections });
    }, [fileUuid]);

    const correct = useCallback((edit: WordEdit) => change(apiUrl(routes.fileCorrections, { uuid: fileUuid }), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(edit),
    }), [change, fileUuid]);
    const drop = useCallback(() => change(apiUrl(routes.fileCorrections, { uuid: fileUuid }), { method: 'DELETE' }), [change, fileUuid]);
    const reuse = useCallback(() => change(apiUrl(routes.fileCorrectionsReuse, { uuid: fileUuid }), { method: 'POST' }), [change, fileUuid]);

    return { ...(known ? held.corrections : NONE), correct, drop, reuse };
};
