import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EXAMPLE_SETTINGS } from '../../../../types/settings.generated';
import type { UnifiedConfig } from '../../../../types/config';
import ChatServerPart from '../ChatServerPart';

const render = (config: UnifiedConfig, pinned = false) =>
    renderToStaticMarkup(<ChatServerPart config={config} setConfig={() => undefined} pinned={pinned} />);

const tokenField = (html: string) => html.match(/<input id="ai-chat-token"[^>]*>/)?.[0] ?? '';
const urlField = (html: string) => html.match(/<input id="ai-chat-url"[^>]*>/)?.[0] ?? '';

// ai-chat-settings-s1-2026-11-12.md: the chat server's address and token, the pair of AI-Router's.
describe('ChatServerPart', () => {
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
