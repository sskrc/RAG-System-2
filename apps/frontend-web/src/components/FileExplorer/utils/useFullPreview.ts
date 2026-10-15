import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, apiClient } from '../../../lib/api';
import type { Inode } from '../../../types';
import useEventCallback from '../../../hooks/useEventCallback';
// Type only: the registry itself loads with the lazy preview overlay.
import type { MidiHandoff } from '../Viewers/Registry';
import { saveCollabDocument } from '../Viewers/Code/collabSession';
import {
    FILE_QUERY_PARAM,
    PREVIEW_QUERY_PARAM,
    getExplorerRouteKey,
    getExplorerUiHistoryEntry,
    getPreviewOpenFromUrl,
    pushExplorerUiHistoryEntry,
    type ExplorerUiHistoryEntry,
} from './explorerUrl';

const MIDI_START: MidiHandoff = { tick: 0, isPlaying: false };

/** What Back or Forward did to the preview: left its entry (`sameFolder` when the folder in the URL did not change), entered one, or nothing. */
export type PreviewPop = { left: true; sameFolder: boolean } | { left: false } | null;


/**
 * The explorer's full-screen preview: the file, the text being edited and
 * its save, the emulator switch, the MIDI position, and the history entry
 * opening it pushes (`?file=…&preview=1`), so Back closes it.
 */
/** `files`: the listing as shown; the arrows page through its files (folders skipped). */
export const useFullPreview = (files: Inode[]) => {
    const { t } = useTranslation();
    const [file, setFile] = useState<Inode | null>(null);
    const [editContent, setEditContent] = useState('');
    const [saveLoading, setSaveLoading] = useState(false);
    const [forceEmulatorActive, setForceEmulatorActive] = useState(false);
    const [midiHandoff, setMidiHandoff] = useState<MidiHandoff>(MIDI_START);
    const historyEntryRef = useRef<ExplorerUiHistoryEntry | null>(null);

    /** Closed without touching the history (a URL restore, a file gone). */
    const reset = useEventCallback(() => {
        setMidiHandoff(MIDI_START);
        setFile(null);
        setForceEmulatorActive(false);
        setEditContent('');
    });

    /**
     * Open `file`. The first open pushes a history entry (and writes the
     * file into the URL of the entry below it); stepping to another file
     * keeps the entry. The body is not read here: the overlay reads the head,
     * and text up to a cap, and hands the text back through setEditContent;
     * it reads an archive's listing itself too. This used to download the
     * whole file for anything outside a hand-kept list, which left out disk
     * images and forced models in: a 293 MB .vhd crashed the tab
     * (virtual-disk-preview-oom-2026-09-29.md).
     */
    const open = useEventCallback((next: Inode, options: { emulator?: boolean } = {}) => {
        const current = getExplorerUiHistoryEntry();
        if (current?.kind === 'preview' && getPreviewOpenFromUrl()) historyEntryRef.current = current;
        const alreadyOpen = historyEntryRef.current && current?.id === historyEntryRef.current.id;
        if (!alreadyOpen) {
            const baseUrl = new URL(window.location.href);
            if (next.file_uuid) baseUrl.searchParams.set(FILE_QUERY_PARAM, next.file_uuid);
            baseUrl.searchParams.delete(PREVIEW_QUERY_PARAM);
            window.history.replaceState(window.history.state, '', `${baseUrl.pathname}${baseUrl.search}${baseUrl.hash}`);
            const previewUrl = new URL(baseUrl);
            if (next.file_uuid) previewUrl.searchParams.set(PREVIEW_QUERY_PARAM, '1');
            historyEntryRef.current = pushExplorerUiHistoryEntry('preview', previewUrl);
        }
        setForceEmulatorActive(Boolean(options.emulator));
        setFile(next);
        setEditContent('');
    });

    /** The close button and Escape: back over the entry opening pushed, or just closed when there is none. */
    const requestClose = useEventCallback(() => {
        const entry = historyEntryRef.current;
        if (entry && getExplorerUiHistoryEntry()?.id === entry.id) {
            window.history.back();
            return;
        }
        historyEntryRef.current = null;
        reset();
    });

    /** Back or Forward moved: leaving the preview's entry closes it; arriving on a preview entry takes it. */
    const popState = useEventCallback((): PreviewPop => {
        const current = getExplorerUiHistoryEntry();
        const entry = historyEntryRef.current;
        if (entry && !(current?.id === entry.id && getPreviewOpenFromUrl())) {
            historyEntryRef.current = null;
            reset();
            return { left: true, sameFolder: getExplorerRouteKey() === entry.routeKey };
        }
        if (current?.kind === 'preview' && getPreviewOpenFromUrl()) {
            historyEntryRef.current = current;
            return { left: false };
        }
        return null;
    });

    const save = useEventCallback(async () => {
        if (!file?.file_uuid) return false;
        setSaveLoading(true);
        try {
            // Prefer the collaborative session: the server persists the merged
            // document (all participants' edits), not just this client's view.
            const savedViaCollab = await saveCollabDocument(file.file_uuid).catch(() => false);
            if (!savedViaCollab) await apiClient.put(api.fs(`files/${file.file_uuid}`), { content: editContent });
            return true;
        } catch (err) {
            console.error('Save failed:', err);
            alert(t('explorer.saveFailed'));
            return false;
        } finally {
            setSaveLoading(false);
        }
    });

    /** A file is gone: its preview closes. */
    const forget = useEventCallback((ino: number) => {
        setFile((prev) => (prev?.id === ino ? null : prev));
    });

    /** A file was read again: the preview follows it, or closes when it left the folder. */
    const follow = useEventCallback((inode: Inode, here: boolean) => {
        setFile((prev) => {
            if (!prev) return prev;
            const matches = prev.id === inode.id || (here && prev.name === inode.name && prev.parent_id === inode.parent_id);
            if (!matches) return prev;
            return here ? inode : null;
        });
    });

    const previewable = useMemo(() => files.filter((candidate) => candidate.kind !== 'Directory'), [files]);
    const index = file ? previewable.findIndex((candidate) => candidate.id === file.id) : -1;
    /** The file before (-1) or after (+1) the one open, or null at either end. */
    const neighbour = (delta: -1 | 1): Inode | null => (index === -1 ? null : previewable[index + delta] ?? null);

    return {
        file,
        open,
        requestClose,
        reset,
        popState,
        editContent,
        setEditContent,
        save,
        saveLoading,
        forceEmulatorActive,
        setForceEmulatorActive,
        midiHandoff,
        setMidiHandoff,
        forget,
        follow,
        neighbour,
    };
};
