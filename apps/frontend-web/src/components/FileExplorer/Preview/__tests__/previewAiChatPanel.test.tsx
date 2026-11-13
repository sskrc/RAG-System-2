import type { ReactElement } from 'react';
import { prerender } from 'react-dom/static';
import { describe, expect, it, vi } from 'vitest';

/**
 * The chat beside the preview is asked about the open file: the panel hands
 * the file's uuid to the chat as the app's id of it (`selectedFileId`, which
 * the chat sends as `selected_file_id` and the server reads:
 * ai-assets-s2-rn12-2026-11-13.md).
 */

const chat = vi.fn<(props: Record<string, unknown>) => null>(() => null);
vi.mock('../../../RagSystemChat/RagSystemChat', () => ({ default: (props: Record<string, unknown>) => chat(props) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const { default: PreviewAiChatPanel } = await import('../PreviewAiChatPanel');

/** The panel drawn through, the lazily loaded chat included. */
const draw = async (element: ReactElement) => {
    const { prelude } = await prerender(element);
    await new Response(prelude).text();
};

describe('the chat beside the preview', () => {
    it('is asked about the open file, by its uuid', async () => {
        await draw(<PreviewAiChatPanel open fileUuid="u-open" onClose={() => undefined} />);
        expect(chat).toHaveBeenCalled();
        expect(chat.mock.calls[0][0]).toMatchObject({ selectedFileId: 'u-open', embedded: true });
    });

    it('is not mounted while the panel is closed', async () => {
        chat.mockClear();
        await draw(<PreviewAiChatPanel open={false} fileUuid="u-open" onClose={() => undefined} />);
        expect(chat).not.toHaveBeenCalled();
    });
});
