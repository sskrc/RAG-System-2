import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EXAMPLE_SETTINGS } from '../../../../types/settings.generated';
import type { UnifiedConfig } from '../../../../types/config';
import ChatServerPart from '../ChatServerPart';

import type { ChatServerStatus } from '../../../../types/api.generated';

const render = (config: UnifiedConfig, pinned = false, status?: ChatServerStatus) =>
    renderToStaticMarkup(<ChatServerPart config={config} setConfig={() => undefined} pinned={pinned} status={status} />);

const tokenField = (html: string) => html.match(/<input id="ai-chat-token"[^>]*>/)?.[0] ?? '';
const urlField = (html: string) => html.match(/<input id="ai-chat-url"[^>]*>/)?.[0] ?? '';

// ai-chat-settings-s1-2026-11-12.md: the chat server's address and token, the pair of AI-Router's.
describe('ChatServerPart', () => {
    // ai-chat-turns-s3-2026-11-13.md: the chat runs on the chat server, so the part says what the backend found of it.
    it('says whether the chat server answers, and what its token may do', () => {
        const up = render(EXAMPLE_SETTINGS, false, { configured: true, reach: 'up', origin: 'https://chat.example.com', version: '0.1.0', token_name: 'rag', skip_confirmation: true, router: 'up', models: 3, tools: 9 });
        expect(up).toContain('settings.aiBackends.chat.reach.up');
        expect(up).toContain('https://chat.example.com');
        expect(up).not.toContain('settings.aiBackends.chat.noSkip');
        expect(up).not.toContain('settings.aiBackends.chat.routerState');
        const narrow = render(EXAMPLE_SETTINGS, false, { configured: true, reach: 'up', skip_confirmation: false, router: 'refused', models: 0, tools: 0 });
        expect(narrow).toContain('settings.aiBackends.chat.noSkip');
        expect(narrow).toContain('settings.aiBackends.chat.noModels');
        expect(narrow).toContain('settings.aiBackends.chat.routerState');
        const down = render(EXAMPLE_SETTINGS, false, { configured: true, reach: 'down', error: 'the chat server answered HTTP 401 (invalid_token)' });
        expect(down).toContain('settings.aiBackends.chat.reach.down');
        expect(down).toContain('invalid_token');
        expect(down).not.toContain('settings.aiBackends.chat.notAsked');
    });

    it('says which of the two settings is missing, and that there is no chat without both', () => {
        const none = (missing?: 'url' | 'token') => render(EXAMPLE_SETTINGS, false, { configured: false, reach: 'disabled', ...(missing ? { missing } : {}) });
        expect(none()).toContain('settings.aiBackends.chat.none');
        expect(none('url')).toContain('settings.aiBackends.chat.missingUrl');
        expect(none('token')).toContain('settings.aiBackends.chat.missingToken');
        expect(none('token')).not.toContain('settings.aiBackends.chat.none<');
        // The setup page asks nobody: no status, no line.
        expect(render(EXAMPLE_SETTINGS)).not.toContain('settings.aiBackends.chat.reach');
    });

    it('asks for a token the browser neither fills in nor keeps', () => {
        const field = tokenField(render(EXAMPLE_SETTINGS));
        expect(field).toContain('type="password"');
        // The server markup keeps React's spelling; HTML attribute names are not case sensitive.
        expect(field).toMatch(/ autocomplete="new-password"/i);
        expect(field).toContain('value=""');
        expect(field).toContain('placeholder="aic_…"');
    });

    it('on the setup page, says a token is set and that the path is kept, without either', () => {
        // What /api/setup/defaults sends: the origin, no token, and the names of what the server holds.
        const html = render({
            ...EXAMPLE_SETTINGS,
            ai_chat_url: 'https://chat.example.com:8443',
            ai_chat_token: '',
            configured_secrets: ['ai_chat_url', 'ai_chat_token'],
        });
        expect(urlField(html)).toContain('value="https://chat.example.com:8443"');
        expect(html).toContain('settings.aiBackends.chat.pathHidden');
        expect(tokenField(html)).toContain('placeholder="setup.fields.secretConfigured"');
        expect(tokenField(html)).toContain('value=""');
        expect(html).toContain('settings.aiBackends.chat.tokenKeptHint');
    });

    it('says nothing of a path or a token the server does not hold', () => {
        const html = render({ ...EXAMPLE_SETTINGS, ai_chat_url: 'https://chat.example.com', configured_secrets: [] });
        expect(html).not.toContain('settings.aiBackends.chat.pathHidden');
        expect(tokenField(html)).not.toContain('setup.fields.secretConfigured');
        // The settings screen holds the token itself: an emptied field is not kept.
        expect(html).not.toContain('settings.aiBackends.chat.tokenKeptHint');
    });

    it('locks the fields the environment sets', () => {
        const html = render(EXAMPLE_SETTINGS, true);
        expect(urlField(html)).toContain('disabled=""');
        expect(tokenField(html)).toContain('disabled=""');
        expect(html.match(/<input type="checkbox"[^>]*>/)?.[0]).toContain('disabled=""');
    });
});
