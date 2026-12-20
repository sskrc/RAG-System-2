import { useEffect, useState } from 'react';
import { useChatTransport, type ChatSettingsKind } from './chatTransport';

/**
 * A number that goes up each time `kind` changed elsewhere, or news may have been missed
 * (`ChatTransport.watchSettings`, code-leftovers-2026-12-20.md L11): a dialog that reads it when it opens reads it
 * again with this among what its reading depends on. Zero, and nothing heard, while `enabled` is false or the app
 * cannot tell.
 */
export const useChatSettingsNews = (kind: ChatSettingsKind, enabled = true): number => {
    const transport = useChatTransport();
    const [heard, setHeard] = useState(0);
    useEffect(() => {
        if (!enabled || !transport.watchSettings) return undefined;
        return transport.watchSettings({
            onChange: (changed) => {
                if (changed === kind) setHeard((count) => count + 1);
            },
            onResync: () => setHeard((count) => count + 1),
        });
    }, [enabled, kind, transport]);
    return heard;
};
