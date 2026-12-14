import { useContext, useEffect, useSyncExternalStore } from 'react';
import type { Inode } from '../../../types';
import { apiUrl, routes } from '../../../lib/api';
import { readRange } from '../../../lib/rangeBuffer';
import { WEBM_SNIFF_BYTES, isAudioOnlyWebmHead } from './webmSniff';
import { ShareContext } from '../Viewers/Common/ShareContext';

/*
 * Whether a `.webm` in a listing is a sound (webm-audio-only-2026-12-15.md).
 * The listing has the name and no more, and the name says video; the head
 * says which. A row that is drawn reads its file's head once (one Range
 * request, `WEBM_SNIFF_BYTES`), a few files at a time, and the answer is kept
 * for that content of the file (`file_uuid` and `content_version`): the rows
 * drawn again, the grid and the list, the preview's header ask without reading.
 * A read that failed keeps no answer, and a file no drawn row wants any more
 * before its turn is not read.
 */

const READS_AT_ONCE = 3;

const answers = new Map<string, boolean>();
const asked = new Set<string>();
/** How many drawn rows want each file's answer. */
const wanting = new Map<string, number>();
const waiting: Array<{ key: string; url: string }> = [];
const listeners = new Set<() => void>();
let reading = 0;

const isWebmName = (name: string) => name.toLowerCase().endsWith('.webm');

/** The file's content: its uuid and version, or (a conversation's file, which has no uuid) the URL of its bytes, which never change. */
const keyOf = (file: Pick<Inode, 'file_uuid' | 'content_version' | 'mtime' | 'content_url'>) =>
    file.file_uuid ? `${file.file_uuid}:${file.content_version ?? file.mtime}` : `url:${file.content_url}`;

const tell = () => listeners.forEach((listener) => listener());

const readNext = () => {
    while (reading < READS_AT_ONCE && waiting.length > 0) {
        const { key, url } = waiting.shift()!;
        reading += 1;
        readRange(url, 0, WEBM_SNIFF_BYTES)
            .then((read) => {
                const sound = isAudioOnlyWebmHead(read.bytes);
                answers.set(key, sound);
                if (sound) tell();
            }, () => {
                // Not read (the network, a file gone): no answer is kept, and a row drawn later asks again.
                asked.delete(key);
            })
            .finally(() => {
                reading -= 1;
                readNext();
            });
    }
};

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

/**
 * True once the head of `file` (a `.webm`) has been read and says sound and
 * no picture; false for any other file, and until then. A folder, a file
 * without its bytes' id or their URL, and any other name are not read.
 */
export const useWebmSound = (file: Inode | null | undefined): boolean => {
    const readable = Boolean(file && file.kind !== 'Directory' && (file.file_uuid || file.content_url) && isWebmName(file.name));
    const key = readable && file ? keyOf(file) : '';
    // Under a share, through the share's route: the owner's would refuse a visitor, and a refusal
    // sends a signed-in visitor to the sign-in page.
    const { shareToken } = useContext(ShareContext);
    const url = readable && file
        ? file.content_url || apiUrl(routes.file, { uuid: file.file_uuid }, shareToken ? { share: shareToken } : undefined)
        : '';
    useEffect(() => {
        if (!key) return undefined;
        wanting.set(key, (wanting.get(key) ?? 0) + 1);
        if (!asked.has(key)) {
            asked.add(key);
            waiting.push({ key, url });
            readNext();
        }
        return () => {
            const left = (wanting.get(key) ?? 1) - 1;
            if (left > 0) {
                wanting.set(key, left);
                return;
            }
            wanting.delete(key);
            // No row wants it now: a read still waiting for its turn waits no longer.
            const at = waiting.findIndex((item) => item.key === key);
            if (at >= 0) {
                waiting.splice(at, 1);
                asked.delete(key);
            }
        };
    }, [key, url]);
    return useSyncExternalStore(subscribe, () => (key ? answers.get(key) === true : false));
};

/** For tests: forget every answer. */
export const forgetWebmSounds = () => {
    answers.clear();
    asked.clear();
    wanting.clear();
    waiting.length = 0;
};
