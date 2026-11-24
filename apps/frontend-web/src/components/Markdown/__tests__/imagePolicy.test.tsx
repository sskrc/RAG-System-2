import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import GrowiMarkdownPreview from '../GrowiMarkdownPreview';
import { isLocalImageSrc } from '../imagePolicy';
import { PlantUmlServerContext, type PlantUmlServer } from '../plantUmlServer';

// security-review-2026-10-06.md SR-6: what a diagram's SVG names must not load
// from elsewhere by itself. (A document's own images go through the asset
// resolver, and the chat's policy is held by src/chat/ui/markdown/__tests__/imagePolicy.test.tsx.)

const ORIGIN = 'https://rag.example';
describe('isLocalImageSrc', () => {
    it('takes this origin, data: and blob: from this origin', () => {
        for (const src of [
            '/api/fs/files/abc/thumbnail',
            'images/a.png',
            `${ORIGIN}/api/fs/ai/chat/attachments/1`,
            'data:image/png;base64,AAAA',
            `blob:${ORIGIN}/0b3c7d1e-0000-4000-8000-000000000000`,
        ]) {
            expect(isLocalImageSrc(src, ORIGIN), src).toBe(true);
        }
    });

    it('refuses every spelling of another host', () => {
        for (const src of [
            'https://evil.example/p.png?q=secret',
            'http://rag.example/p.png',
            '//evil.example/p.png',
            '\\\\evil.example/p.png',
            '/\\evil.example/p.png',
            'blob:https://evil.example/0b3c7d1e',
            'https://rag.example.evil.example/p.png',
        ]) {
            expect(isLocalImageSrc(src, ORIGIN), src).toBe(false);
        }
    });
});

describe('GrowiMarkdownPreview and a PlantUML diagram', () => {
    const renderPlantUml = (server: PlantUmlServer | null) => {
        const preview = <GrowiMarkdownPreview content={'```plantuml\nAlice -> Bob: secret\n```'} variant="dark" />;
        return renderToStaticMarkup(server ? <PlantUmlServerContext.Provider value={server}>{preview}</PlantUmlServerContext.Provider> : preview);
    };

    it('draws a PlantUML diagram from the server the app names', () => {
        expect(renderPlantUml({ status: 'ready', url: `${ORIGIN}/plantuml/svg/` })).toContain(`<img src="${ORIGIN}/plantuml/svg/`);
    });

    it('sends nothing anywhere when the app names no PlantUML server', () => {
        for (const html of [renderPlantUml(null), renderPlantUml({ status: 'unavailable', reason: 'disabled' })]) {
            expect(html).not.toContain('<img');
            expect(html).toContain('external-service-unavailable');
            expect(html).toContain('Alice -&gt; Bob: secret');
        }
    });

    it('draws nothing while the app has not said', () => {
        expect(renderPlantUml({ status: 'loading' })).not.toContain('Alice');
    });
});
