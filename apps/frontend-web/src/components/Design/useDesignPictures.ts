import { useContext, useEffect, useState } from 'react';
import { ChatSessionIdContext, attachmentUrlsOf } from '../../chat/attachmentUrls';
import { useChatTransport } from '../../chat/chatTransport';
import { pictureIdsOf, pictureType, withPictures } from './designImages';

/** The most one picture may be, put into the page. */
const MAX_PICTURE_BYTES = 8 * 1024 * 1024;

const dataUrlOf = (bytes: Uint8Array, type: string): string => {
    let binary = '';
    for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    return `data:${type};base64,${btoa(binary)}`;
};

/**
 * The page as the canvas and the run draw it: the conversation's pictures it
 * names (`chat:<id>`) read through the conversation (another's id is not found)
 * and put in (design-workspace-2026-11-23.md D9). The page as written until
 * they are here.
 */
export const useDesignPictures = (html: string | null): string | null => {
    const transport = useChatTransport();
    const sessionId = useContext(ChatSessionIdContext);
    const [done, setDone] = useState<{ from: string; html: string } | null>(null);
    useEffect(() => {
        if (!html) return undefined;
        const ids = pictureIdsOf(html);
        if (ids.length === 0) return undefined;
        let cancelled = false;
        const urls = attachmentUrlsOf(transport, sessionId);
        void Promise.all(ids.map(async (id): Promise<[string, string] | null> => {
            try {
                const bytes = new Uint8Array(await transport.readUrl(urls.attachmentUrl(id)));
                const type = bytes.length <= MAX_PICTURE_BYTES ? pictureType(bytes) : null;
                return type ? [id, dataUrlOf(bytes, type)] : null;
            } catch {
                return null;
            }
        })).then((found) => {
            if (!cancelled) setDone({ from: html, html: withPictures(html, new Map(found.filter((entry): entry is [string, string] => entry !== null))) });
        });
        return () => {
            cancelled = true;
        };
    }, [html, transport, sessionId]);
    if (!html) return null;
    return done?.from === html ? done.html : html;
};
