import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AiRouterStatus } from '../../../../types/api.generated';
import { EXAMPLE_SETTINGS } from '../../../../types/settings.generated';
import type { UnifiedConfig } from '../../../../types/config';
import AiRouterPart from '../AiRouterPart';
import en from '../../../../locales/en/translation.json';
import ja from '../../../../locales/ja/translation.json';

const render = (status: AiRouterStatus | undefined, config: UnifiedConfig = EXAMPLE_SETTINGS) =>
    renderToStaticMarkup(<AiRouterPart config={config} setConfig={() => undefined} status={status} pinned={false} />);

const tokenField = (html: string) => html.match(/<input id="ai-router-token"[^>]*>/)?.[0] ?? '';

const answered: AiRouterStatus = {
    configured: true,
    reach: 'up',
    version: '0.1.0',
    token_name: 'rag-system',
    external_providers: false,
    services: [
        { kind: 'ocr', state: 'up', rows: 1, up: 1 },
        { kind: 'whisper', state: 'down', rows: 1, up: 0 },
        { kind: 'tts', state: 'unavailable', rows: 0, up: 0 },
    ],
};

// ai-router-2026-11-01.md C1: what the app can use is what the router says of the token.
describe('AiRouterPart', () => {
    it('shows each kind of work by what the router said of it', () => {
        const html = render(answered);
        expect(html).toContain('settings.aiBackends.router.reach.up');
        expect(html).toContain('>ocr<'); // the test's `t` answers with the default, the kind's own name
        for (const state of ['up', 'down', 'unavailable']) {
            expect(html).toContain(`settings.aiBackends.router.state.${state}`);
        }
        // A kind that is not the token's has no count of rows.
        expect(html.match(/settings\.aiBackends\.router\.rows/g)).toHaveLength(2);
        expect(html).not.toContain('settings.aiBackends.router.none');
    });

    // ai-chat-s4-fixes-2026-11-14.md: `search` (the Web search) was added to the router's
    // kinds and was shown by its own name, untranslated.
    it('names every kind of work the router has, in both languages', () => {
        const kinds = ['llm', 'embedding', 'whisper', 'ocr', 'faces', 'clip', 'tts', 'separation', 'upscale', 'image-gen', 'music', 'search'];
        for (const [language, names] of [['ja', ja.settings.aiBackends.router.kinds], ['en', en.settings.aiBackends.router.kinds]] as const) {
            expect(Object.keys(names).sort(), language).toEqual([...kinds].sort());
            for (const kind of kinds) expect((names as Record<string, string>)[kind], `${language} ${kind}`).not.toBe(kind);
        }
    });

    it('says there is no AI when no router is set, and why when it is out of reach', () => {
        const none = render({ configured: false, reach: 'disabled', services: [] });
        expect(none).toContain('settings.aiBackends.router.none');
        expect(none).not.toContain('<ul');
        const away = render({ configured: true, reach: 'down', error: 'AI-Router did not answer: timed out', services: [] });
        expect(away).toContain('AI-Router did not answer: timed out');
        expect(away).toContain('settings.aiBackends.router.reach.down');
        expect(away).not.toContain('settings.aiBackends.router.notAsked');
    });

    // ai-chat-settings-s1-2026-11-12.md: the setup page has no router status; the server names the
    // token it holds in `configured_secrets`, and a blank field keeps it there only.
    it('on the setup page, says a configured token is set and kept when left blank', () => {
        const html = render(undefined, { ...EXAMPLE_SETTINGS, ai_router_url: 'http://127.0.0.1:8700', ai_router_token: '', configured_secrets: ['ai_router_token'] });
        expect(html).toContain('value="http://127.0.0.1:8700"');
        expect(tokenField(html)).toContain('placeholder="setup.fields.secretConfigured"');
        expect(tokenField(html)).toMatch(/ autocomplete="new-password"/i);
        expect(html).toContain('settings.aiBackends.router.tokenKeptHint');
        expect(html).not.toContain('air_secret');
        expect(render(undefined)).not.toContain('role="note"');
    });

    it('on the settings screen, does not say an emptied token is kept', () => {
        // The screen is sent the token; an emptied field saves an empty token.
        const html = render(answered, { ...EXAMPLE_SETTINGS, ai_router_url: 'http://127.0.0.1:8700', ai_router_token: '' });
        expect(tokenField(html)).toContain('placeholder="air_…"');
        expect(html).not.toContain('settings.aiBackends.router.tokenKeptHint');
    });

    // ai-router-2026-11-01.md C2: a model other than the index's stops the index; the administrator is asked to index again.
    it('asks the administrator to index again when the embedding model changed, and only then', () => {
        const changed = render({ ...answered, embedding: { state: 'changed', recorded_model: 'bge-m3', router_model: 'e5-large' } });
        expect(changed).toContain('settings.aiBackends.router.embeddingChanged');
        expect(changed).toContain('settings.aiBackends.router.reindex');
        for (const state of ['compatible', 'unrecorded'] as const) {
            const html = render({ ...answered, embedding: { state } });
            expect(html).not.toContain('settings.aiBackends.router.embeddingChanged');
            expect(html).not.toContain('settings.aiBackends.router.reindex');
        }
        expect(render(answered)).not.toContain('settings.aiBackends.router.reindex');
    });
});
