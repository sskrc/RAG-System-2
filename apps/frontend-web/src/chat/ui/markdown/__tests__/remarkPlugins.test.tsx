import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { CHAT_REMARK_PLUGINS } from '../remarkPipeline';
import { remarkChatWikiLinks } from '../remarkPlugins';

const render = (markdown: string) => renderToStaticMarkup(
    <ReactMarkdown remarkPlugins={CHAT_REMARK_PLUGINS}>{markdown}</ReactMarkdown>,
);

describe('alerts', () => {
    it('make a callout of a blockquote that starts with [!NOTE] (any of the five, in any case)', () => {
        const html = render('> [!NOTE]\n> Remember this.');
        expect(html).toContain('class="chat-md-alert chat-md-alert--note"');
        expect(html).toContain('Remember this.');
        expect(html).not.toContain('[!NOTE]');
        expect(render('> [!warning] careful')).toContain('chat-md-alert--warning');
    });

    it('leave an ordinary quote alone', () => {
        const html = render('> just a quote');
        expect(html).toContain('<blockquote>');
        expect(html).not.toContain('chat-md-alert');
    });
});

describe('directives', () => {
    it('draw :::note and its aliases as the same callouts, with the label the author gave', () => {
        const html = render(':::tip[Custom label]\nBody text.\n:::');
        expect(html).toContain('chat-md-alert chat-md-alert--tip');
        expect(html).toContain('data-alert-label="Custom label"');
        expect(html).toContain('Body text.');
        expect(render(':::danger\nx\n:::')).toContain('chat-md-alert--caution');
        expect(render(':::info\nx\n:::')).toContain('chat-md-alert--note');
    });

    it('give back the source of a directive that is no alert, so a colon in text survives', () => {
        expect(render('done :white_check_mark: and :smile:')).not.toContain('chat-md-alert');
        expect(render(':::unknown\nbody\n:::')).toContain(':::unknown');
        expect(render('a :foo[bar]{x=1} b')).toContain(':foo[bar]{x=1}');
    });
});

describe('wiki links', () => {
    it('make [[/path]] and [[label>path]] links, except inside a link, an image or code', () => {
        expect(render('see [[/Sandbox]]')).toContain('<a href="/Sandbox">/Sandbox</a>');
        expect(render('see [[the guide>./Guide]]')).toContain('<a href="./Guide">the guide</a>');
        expect(render('`[[/in code]]`')).toContain('<code>[[/in code]]</code>');
        expect(render('[a [[/b]] c](https://example.com/)').match(/<a /g)?.length).toBe(1);
    });

    it('are looked for in a time that grows with the text, not with its square (a line of openers with no closer)', () => {
        // Every `[[` of a line is a start, and a start with no `]]` searches on. Unbounded, each of the 25,000 starts below
        // reads the 50,000 characters after it: minutes. Bounded (a label of 200, a target of 500), a start reads 700 at most.
        for (const value of ['[['.repeat(25_000), '[[a'.repeat(25_000), '[[a>'.repeat(25_000), `[[${'a>'.repeat(40_000)}`]) {
            const tree = { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value }] }] };
            const start = performance.now();
            remarkChatWikiLinks()(tree);
            expect(performance.now() - start, value.slice(0, 8)).toBeLessThan(2000);
            expect(tree.children[0].children).toHaveLength(1);
        }
    });

    it('are no links past the bound of a target: 501 characters (500 is a link still)', () => {
        expect(render(`[[/${'t'.repeat(500)}]]`)).not.toContain('<a ');
        expect(render(`[[/${'t'.repeat(499)}]]`)).toContain('<a ');
    });
});
