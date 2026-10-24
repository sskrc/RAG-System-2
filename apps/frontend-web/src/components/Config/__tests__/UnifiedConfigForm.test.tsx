import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import UnifiedConfigForm from '../UnifiedConfigForm';
import { EXAMPLE_SETTINGS } from '../../../types/settings.generated';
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
        const on = checkbox(render(EXAMPLE_SETTINGS), 'ai_chat_ytdlp_enabled');
        expect(on).toContain('type="checkbox"');
        expect(on).toContain('checked');
        const off = checkbox(render({ ...EXAMPLE_SETTINGS, ai_chat_ytdlp_enabled: false }), 'ai_chat_ytdlp_enabled');
        expect(off).toContain('type="checkbox"');
        expect(off).not.toContain('checked');
    });
});

describe('UnifiedConfigForm backend access', () => {
    // security-review-fixes-2026-10-06.md SR-17: fs and gdrive carry one owner and
    // ACL from their settings, and the form shows and edits them.
    it('offers the owner and the ACL on fs and gdrive backends only', () => {
        const base = EXAMPLE_SETTINGS;
        const fs = render({
            ...base,
            backends: [{ name: 'docs', backend_type: 'fs', path: '/srv/docs', owner_uid: 20001, acl: { '*': ['Read', 'Execute'] } }],
        });
        expect(fs).toContain('setup.backend.ownerUid');
        expect(fs).toContain('value="20001"');
        expect(fs).toContain('value="*"');
        expect(fs).toMatch(/<input type="checkbox" checked=""[^>]*\/>acl\.permissions\.Read/);
        expect(fs).toMatch(/<input type="checkbox"(?! checked)[^>]*\/>acl\.permissions\.Write/);

        const unset = render({ ...base, backends: [{ name: 'docs', backend_type: 'fs', path: '/srv/docs' }] });
        expect(unset).toContain('setup.backend.noAclEntries');

        const drive = render({ ...base, backends: [{ name: 'drive', backend_type: 'gdrive', google_root_folder_id: 'root' }] });
        expect(drive).toContain('setup.backend.ownerUid');

        const object = render(base);
        expect(object).not.toContain('setup.backend.ownerUid');
    });
});
