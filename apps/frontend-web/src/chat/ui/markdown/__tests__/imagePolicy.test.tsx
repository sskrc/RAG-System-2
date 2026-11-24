import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import ChatMarkdown from '../ChatMarkdown';
import { chatPictures } from '../../../chatImagePolicy';
import { ChatHostContext, type PlantUmlServer } from '../../../chatHost';
import { standaloneChatHost } from '../../../testing/standaloneChatHost';
import { WithWords } from './withWords';

// A reply in the chat must not load an image from elsewhere by itself
// (chatImagePolicy.ts: a same-origin GET carries the session, so even "this origin" is not enough).

const ORIGIN = 'https://chat.example';
const attachmentUrl = (id: string) => `/api/chat/attachments/${id}`;
const pictures = chatPictures(attachmentUrl);
const allowChat = (src: string) => pictures.mayLoad(src, ORIGIN);

const draw = (markdown: string, allowImageSrc: (src: string) => boolean = allowChat, wrap: (node: ReactNode) => ReactNode = (node) => node) =>
    renderToStaticMarkup(<WithWords>{wrap(<ChatMarkdown content={markdown} zoomableMedia allowImageSrc={allowImageSrc} />)}</WithWords>);

describe('ChatMarkdown with the chat\'s image policy', () => {
    it('draws an image from elsewhere as a link, not an <img>', () => {
        const html = draw('look ![the chart](https://evil.example/p.png?q=secret)');
        expect(html).not.toContain('<img');
        expect(html).toContain('href="https://evil.example/p.png?q=secret"');
        expect(html).toContain('>the chart</a>');
    });

    it('does the same for raw HTML in the reply', () => {
        const html = draw('<img src="https://evil.example/p.png?q=secret" alt="x">');
        expect(html).not.toContain('<img');
        expect(html).toContain('href="https://evil.example/p.png?q=secret"');
    });

    it('keeps the link text only when the image is already inside a link', () => {
        const html = draw('[![badge](https://evil.example/b.svg)](https://example.org/)');
        expect(html).not.toContain('<img');
        expect(html).not.toContain('href="https://evil.example/b.svg"');
        expect(html).toContain('href="https://example.org/"');
    });

    it('still draws one of the chat\'s own pictures (an attachment)', () => {
        expect(draw('![figure](/api/chat/attachments/1)')).toContain('src="/api/chat/attachments/1"');
    });

    it('does not draw a path of this origin that is not a picture of the chat\'s (a GET of it carries the session)', () => {
        const html = draw('![](/api/auth/logout)');
        expect(html).not.toContain('<img');
        expect(html).toContain('href="/api/auth/logout"');
    });

    it('draws a picture of another origin as a link even when the policy is "everything but this": there is no default that lets it through', () => {
        expect(draw('![x](https://example.org/p.png)', () => false)).not.toContain('<img');
    });

    const server = (value: PlantUmlServer | null) => (node: ReactNode) =>
        value === null ? node : <ChatHostContext.Provider value={{ ...standaloneChatHost, plantUmlServer: value }}>{node}</ChatHostContext.Provider>;
    const plantUml = (value: PlantUmlServer | null, allow: (src: string) => boolean = allowChat) =>
        draw('```plantuml\nAlice -> Bob: secret\n```', allow, server(value));

    it('does not send a PlantUML diagram to a server elsewhere', () => {
        const html = plantUml({ status: 'ready', url: 'https://plantuml.example/svg/' });
        expect(html).not.toContain('<img');
        expect(html).toContain('Alice -&gt; Bob: secret');
        expect(html).toContain('href="https://plantuml.example/svg/');
    });

    it('draws a PlantUML diagram when the policy lets the server\'s address through', () => {
        expect(plantUml({ status: 'ready', url: `${ORIGIN}/plantuml/svg/` }, () => true)).toContain(`src="${ORIGIN}/plantuml/svg/`);
    });

    it('sends nothing anywhere when the app names no PlantUML server (the door is open: the diagram is not drawn)', () => {
        for (const html of [plantUml(null), plantUml({ status: 'unavailable', reason: 'disabled' }), plantUml({ status: 'unavailable', reason: 'unconfigured' })]) {
            expect(html).not.toContain('<img');
            expect(html).not.toContain('href=');
            expect(html).toContain('chat-md-service-notice');
            expect(html).toContain('Alice -&gt; Bob: secret');
        }
    });

    it('says which reason, in the words of the reason', () => {
        expect(plantUml({ status: 'unavailable', reason: 'disabled' })).toContain('The app has turned this feature off');
        expect(plantUml({ status: 'unavailable', reason: 'unconfigured' })).toContain('The app has not given a PlantUML server');
    });

    it('draws nothing while the app has not said', () => {
        // Not the notice (there may be a server), not a picture with no address, not the source: nothing.
        expect(plantUml({ status: 'loading' })).toBe('<div class="chat-md"></div>');
    });
});
