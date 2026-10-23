import { useEffect, useRef, useState } from 'react';
import { apiFetchOptional } from '../../../../lib/api';
import type { StoryboardLayout } from '../../../../types/api.generated';
import { useFileUrls } from '../Common/ShareContext';
import { parseStoryboardLayout } from './storyboardMath';

/** How long a missing storyboard (not made yet) is not asked for again. */
const ASK_AGAIN_MS = 30_000;

export interface Storyboard {
    layout: StoryboardLayout;
    imageUrl: string;
}

/**
 * The video's storyboard, asked for the first time the seek bar wants it
 * (`wanted`: the pointer is on the bar), not with the player: most plays
 * never hover. The worker makes it after the upload, so until then the
 * answer is 404 and the bar shows the time alone; it is asked again on a
 * later hover, at most every `ASK_AGAIN_MS`.
 */
export const useStoryboard = (fileUuid: string, shareToken: string | undefined, wanted: boolean): Storyboard | null => {
    const urls = useFileUrls({ shareToken });
    const key = `${urls.shareToken ?? ''}:${fileUuid}`;
    const [found, setFound] = useState<{ key: string; board: Storyboard } | null>(null);
    const asked = useRef<{ key: string; at: number } | null>(null);
    const board = found?.key === key ? found.board : null;

    useEffect(() => {
        if (!wanted || board) return undefined;
        const last = asked.current;
        if (last?.key === key && Date.now() - last.at < ASK_AGAIN_MS) return undefined;
        asked.current = { key, at: Date.now() };
        let alive = true;
        void (async () => {
            const response = await apiFetchOptional(urls.storyboardUrl(fileUuid));
            const layout = response ? parseStoryboardLayout(await response.json().catch(() => null)) : null;
            if (!alive || !layout) return;
            const imageUrl = urls.storyboardImageUrl(fileUuid, layout.content_version);
            // Fetched now, so the first frame shown is not a blank box.
            new Image().src = imageUrl;
            setFound({ key, board: { layout, imageUrl } });
        })();
        return () => {
            alive = false;
        };
    }, [wanted, board, key, fileUuid, urls]);

    return board;
};
