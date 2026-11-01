import { useEffect, useRef } from 'react';
import useEventCallback from '@rag-system/ui-kit/hooks/useEventCallback';
import { goBack, historyMark, markId, onHistoryPop, pushEntry } from '../../router';
import type { ChatBackLayerProps } from '@rag-system/chat-ui/chatHost';

/** The layer's entry: Back from it closes the layer. */
const layerMark = historyMark<string>('__ragChatPreview', (raw) => (typeof raw === 'string' ? raw : null));
/** Whether the entry the layer pushed (`id`) is still the one on top. */
const isOnEntry = (id: string | null) => id !== null && layerMark.read() === id;

/**
 * Something laid over the chat (the file preview, a score) that Back closes
 * rather than leaving the chat (`ChatHost.BackLayer`).
 *
 * Mounting pushes a history entry; paging inside the layer keeps it. Closing
 * by hand (`close`) takes the entry away with Back, and the pop tells the
 * chat. Unmounting without a Back (the conversation was left, or the chat
 * unmounted) while the entry is still on top would leave a dead Back, so the
 * entry is taken away then too. Gone to another page, the entry is under it
 * and stays.
 */
const RagBackLayer = ({ onBack, children }: ChatBackLayerProps) => {
    const entryIdRef = useRef<string | null>(null);
    const handleBack = useEventCallback(onBack);

    useEffect(() => {
        const id = markId('chat-preview');
        pushEntry(null, layerMark.set(id));
        entryIdRef.current = id;
        const stop = onHistoryPop(() => {
            if (isOnEntry(id)) return;
            handleBack();
        });
        return () => {
            stop();
            if (isOnEntry(id)) goBack();
            entryIdRef.current = null;
        };
    }, [handleBack]);

    const close = useEventCallback(() => {
        // The entry pushed on open is consumed; its Back closes the layer.
        if (isOnEntry(entryIdRef.current)) goBack();
        else handleBack();
    });

    return <>{children(close)}</>;
};

export default RagBackLayer;
