import { useEffect, useState } from 'react';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { parseVoiceProject, VOICE_PROJECT_LIMITS, VoiceProjectError } from './voiceProject';
import type { VoiceProject, VoiceProjectErrorCode } from './voiceProject';
import { useContentUrl } from '../Common/ShareContext';

export type VoiceProjectState =
    | { status: 'loading' }
    | { status: 'ready'; project: VoiceProject }
    | { status: 'unsupported' }
    | { status: 'error'; code: VoiceProjectErrorCode | 'unreadable' };

/**
 * The voice project a file holds. Only the first `maxBytes` of it are read
 * (a larger file is refused, not cut: half a project is not one), and the
 * parser is the pure function of its format (`parseVoiceProject`).
 */
export function useVoiceProject(fileUuid: string, filename: string, shareToken?: string): VoiceProjectState {
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const key = `${fileUuid}|${shareToken ?? ''}|${filename}`;
    const [result, setResult] = useState<{ key: string; state: VoiceProjectState } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        (async () => {
            let state: VoiceProjectState;
            try {
                const head = await fetchHead(contentUrl, VOICE_PROJECT_LIMITS.maxBytes, { signal: controller.signal });
                if (head.truncated) throw new VoiceProjectError('tooLarge');
                const project = parseVoiceProject(filename, new TextDecoder('utf-8').decode(head.bytes));
                state = project ? { status: 'ready', project } : { status: 'unsupported' };
            } catch (error) {
                if (controller.signal.aborted) return;
                state = { status: 'error', code: error instanceof VoiceProjectError ? error.code : 'unreadable' };
            }
            setResult({ key, state });
        })();
        return () => controller.abort();
    }, [filename, key, contentUrl]);

    return result?.key === key ? result.state : { status: 'loading' };
}
