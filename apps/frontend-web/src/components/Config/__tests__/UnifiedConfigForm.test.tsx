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
    // The yt-dlp, run_code and HTTP-request tools and the external MCP servers
    // are AI-Router's now (ai-router-2026-11-01.md C5): the form has no switch
    // for them. The switches that are still the app's stay.
    it('offers no switch for what AI-Router owns, and keeps the app\'s own', () => {
        const html = render(EXAMPLE_SETTINGS);
        for (const name of ['ai_chat_ytdlp_enabled', 'code_sandbox_enabled', 'ai_chat_http_request_enabled', 'ai_chat_http_allow_hosts']) {
            expect(html, name).not.toContain(`name="${name}"`);
        }
        for (const name of ['ai_chat_full_access_enabled', 'ai_chat_custom_instructions_enabled']) {
            expect(checkbox(html, name), name).toContain('type="checkbox"');
        }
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

describe('UnifiedConfigForm OIDC client secret', () => {
    // ai-chat-settings-s1-2026-11-12.md: the setup page is not sent the secret; the server names it in
    // `configured_secrets`, and the field says it is set.
    const oidcSecret = (html: string) => html.match(/<input [^>]*name="oidc_client_secret"[^>]*>/)?.[0] ?? '';

    it('says a configured secret is set when the server names it, and only then', () => {
        const auth = { ...EXAMPLE_SETTINGS, auth_enabled: true, oidc_client_secret: '' };
        expect(oidcSecret(render({ ...auth, configured_secrets: ['oidc_client_secret'] }))).toContain('placeholder="setup.fields.secretConfigured"');
        expect(oidcSecret(render({ ...auth, configured_secrets: ['ai_router_token'] }))).not.toContain('placeholder=');
        expect(oidcSecret(render(auth))).not.toContain('placeholder=');
        expect(oidcSecret(render(auth))).toContain('value=""');
    });
});
