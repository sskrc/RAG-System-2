import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import UnifiedConfigForm from '../UnifiedConfigForm';
import { defaultUnifiedConfig } from '../../../types/config';
import type { UnifiedConfig } from '../../../types/config';

const render = (config: UnifiedConfig) =>
    renderToStaticMarkup(
        <UnifiedConfigForm
            mode="runtime"
            config={config}
            setConfig={() => undefined}
            saving={false}
            onSubmit={() => undefined}
            submitLabel="save"
        />,
    );

/** The `<input>` tag of the checkbox called `name`, or '' when there is none. */
const checkbox = (html: string, name: string) => html.match(new RegExp(`<input[^>]*name="${name}"[^>]*>`))?.[0] ?? '';

describe('UnifiedConfigForm chat switches', () => {
    // security-review-2026-10-06.md SR-4: the admin can take the chat's
    // yt-dlp tools out.
    it('offers the yt-dlp switch and shows its state', () => {
        const on = checkbox(render(defaultUnifiedConfig('ja')), 'ai_chat_ytdlp_enabled');
        expect(on).toContain('type="checkbox"');
        expect(on).toContain('checked');
        const off = checkbox(render({ ...defaultUnifiedConfig('ja'), ai_chat_ytdlp_enabled: false }), 'ai_chat_ytdlp_enabled');
        expect(off).toContain('type="checkbox"');
        expect(off).not.toContain('checked');
    });
});
