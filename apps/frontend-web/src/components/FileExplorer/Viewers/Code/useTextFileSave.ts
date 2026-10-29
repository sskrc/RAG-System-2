import { useCallback, useEffect, useRef } from 'react';
import { apiClient, apiUrl, routes } from '../../../../lib/api';
import type { TextChangeMeta } from './CollaborativeMonacoEditor';
import { saveCollabDocument } from './collabSession';

interface TextFileSaveOptions {
    fileUuid?: string;
    /** The text is the file's own, and the caller may write it. */
    editable: boolean;
    onDirtyStateChange?: (dirty: boolean) => void;
    registerSaveHandler?: (handler: () => Promise<boolean>) => () => void;
    /** What the console calls the file when a save fails. */
    label: string;
}

/**
 * The text tab of a viewer that also draws the file (the score viewers),
 * saved as the text editor saves it (PA-190): the preview's save goes to the
 * collaborative session, which holds everyone's edits, and without one the
 * text as shown is written. Its edits used to go into a session no button
 * could save, and vanish on close with "saved" still showing.
 *
 * `loaded` takes the text as read from the file; `changed` takes each edit
 * with what the editor says of it, and tells the preview whether the text
 * now differs from what is saved.
 */
export const useTextFileSave = ({ fileUuid, editable, onDirtyStateChange, registerSaveHandler, label }: TextFileSaveOptions) => {
    const contentRef = useRef<string | null>(null);
    const savedRef = useRef<string | null>(null);

    const loaded = useCallback((text: string) => {
        contentRef.current = text;
        savedRef.current = text;
    }, []);

    const changed = useCallback((text: string, meta?: TextChangeMeta) => {
        contentRef.current = text;
        if (typeof meta?.savedContent === 'string') savedRef.current = meta.savedContent;
        if (editable) onDirtyStateChange?.(meta?.isDirty ?? text !== savedRef.current);
    }, [editable, onDirtyStateChange]);

    const save = useCallback(async (): Promise<boolean> => {
        const text = contentRef.current;
        if (!fileUuid || text === null) return false;
        try {
            // Same order as the explorer's own save: the collaborative session
            // holds everyone's edits; without one, the text as shown.
            const viaCollab = await saveCollabDocument(fileUuid).catch(() => false);
            if (!viaCollab) await apiClient.put(apiUrl(routes.file, { uuid: fileUuid }), { content: text });
            savedRef.current = text;
            onDirtyStateChange?.(false);
            return true;
        } catch (e) {
            console.error(`Failed to save ${label}:`, e);
            return false;
        }
    }, [fileUuid, onDirtyStateChange, label]);

    useEffect(() => {
        if (!registerSaveHandler || !editable) return undefined;
        return registerSaveHandler(save);
    }, [registerSaveHandler, editable, save]);

    return { loaded, changed };
};
