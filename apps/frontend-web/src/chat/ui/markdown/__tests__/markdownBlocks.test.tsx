// @vitest-environment jsdom
import { act, Fragment } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import ChatMarkdown from '../ChatMarkdown';
import { markdownBlocks, rawHtmlOpen, type MarkdownBlocks } from '../markdownBlocks';
import { normalizeLlmMathDelimiters } from '../mathDelimiters';
import { WithWords } from './withWords';

// The answer being written is drawn a block at a time (markdownBlocks.ts). Whatever the cut, the page is the one the
// whole text makes: held here for every length of documents made to be cut in the wrong place.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const nothing = () => false;
const whole = (text: string) => renderToStaticMarkup(<WithWords><ChatMarkdown content={text} allowImageSrc={nothing} /></WithWords>);
/** The blocks drawn one by one, as `ChatMarkdown` puts them side by side. */
const inBlocks = ({ blocks }: MarkdownBlocks) => `<div class="chat-md">${blocks.map((block) => (
    whole(block.text).slice('<div class="chat-md">'.length, -'</div>'.length)
)).join('\n')}</div>`;

const DOCUMENTS: Record<string, string> = {
    prose: '# Title\n\nOne *two*\nthree.\n\nSetext\n---\n\nAfter `a\nb` it.\n\n***\n\n**「閉じ」**と ~~消す~~ :smile:\n',
    lists: '- a\n\n- b\n\n  inside\n\n1. one\n\n2. two\n\n   ```js\n   const a = 1;\n\n   const b = 2;\n   ```\n\npara\n\n* x\n+ y\n\n10) ten\n\n- [ ] todo\n- [x] done\n\nend\n',
    code: 'Text\n\n```js\nconst a = `x`;\n\n# not a title\n\n- no list\n```\n\n    indented\n\n    still\n\n~~~\n```\n\n~~~\n\nend\n\n```\nnever closed\n\nmore',
    math: 'Inline $a+b$.\n\n$$\nx = 1\n\ny = 2\n$$\n\n\\[ z\n\n= 3 \\]\n\nand \\(q\\) end.\n\n\\[ open\n\nto the end',
    tables: '| a | b |\n|---|---|\n| 1 | 2 |\n\n| c | d |\n|:--|--:|\n| `x|y` | **z** |\ntail\n\nafter<br>break\n',
    quotes: '> one\n\n> two\nlazy\n\n> [!NOTE]\n> said\n\n> ```\n> code\n\nout\n\n> - a\n>\n> - b\n\nend\n',
    html: 'A <b>bold</b> x<br>y\n\n<details>\n<summary>More</summary>\n\nInside **md**\n\n- a\n\n</details>\n\nAfter\n\n<!-- said -->\n\nText <kbd>K</kbd>.\n\n<div align="center">\n\n<p>one\n\n</div>\n\nend\n',
    unclosedHtml: 'One\n\nTwo <b>bold\n\nthree\n\nfour </b> five\n\nsix <span>\n\nseven\n',
    otherHtml: 'One\n\n<table><tr><td>\n\ncell\n\n</td></tr></table>\n\nTwo\n\nList<String> of\n\nthree </i>\n\nfour <script>\n\nfive\n',
    directives: 'One\n\n:::note[Label]\nInside\n\nmore\n:::\n\nTwo\n\n:::unknown\nx\n:::\n\n::leaf\n\nThree :smile: 10:30\n\n:::tip\nnever closed\n\nend',
    tabsAndBreaks: 'a\n \t\nb\n\n\n\n\tcode\n\n-\ta\n\n\tb\n\n \n\n  indented para\n\nend  \nhard\n\n',
    carriage: 'one\r\n\r\ntwo\r\n\r\n- a\r\n\r\n- b\r\n\r\nend\r\n',
};
const LINKED = 'See [the page][p] and a note[^1].\n\nMore [p].\n\n[p]: https://example.com "Title"\n\n[^1]: The note.\n\n    Its second paragraph.\n\nEnd [again][p].\n';

describe('the blocks of a document being written', () => {
    it.each(Object.entries(DOCUMENTS))('draw what the whole of it draws, at every length: %s', (_name, document) => {
        let blocks: MarkdownBlocks | null = null;
        const shown = new Map<string, string>();
        const draw = (text: string) => shown.get(text) ?? shown.set(text, whole(text)).get(text)!;
        for (let length = 1; length <= document.length; length += 1) {
            const content = normalizeLlmMathDelimiters(document.slice(0, length));
            blocks = markdownBlocks(blocks, content);
            expect(blocks.blocks.map((block) => block.text).join('')).toBe(content);
            expect(blocks.crossReferences).toBe(false);
            expect(inBlocks(blocks), JSON.stringify(content)).toBe(draw(content));
            // Taking over from the text before is only quicker.
            expect(blocks.blocks).toEqual(markdownBlocks(null, content).blocks);
        }
    }, 60_000);

    it('are cut, so a chunk costs the last of them', () => {
        const document = `${DOCUMENTS.prose}\n${DOCUMENTS.code.replace(/```\nnever[^]*/, '')}\n${DOCUMENTS.html}`;
        expect(markdownBlocks(null, document).blocks.length).toBeGreaterThan(10);
        const before = markdownBlocks(null, `${document}\n\nThe last`);
        const after = markdownBlocks(before, `${document}\n\nThe last one`);
        expect(after.blocks.slice(0, -2).every((block, at) => block === before.blocks[at])).toBe(true);
    });

    it('tell of a definition or a footnote, which reaches blocks far from it', () => {
        expect(markdownBlocks(null, LINKED).crossReferences).toBe(true);
        expect(markdownBlocks(null, 'A [link](https://example.com) and `[x]: y`.\n\nA [^1] alone.').crossReferences).toBe(false);
        expect(markdownBlocks(null, '> [q]: https://example.com\n\n[q]').crossReferences).toBe(true);
    });

    it('take another text for another document', () => {
        const first = markdownBlocks(null, DOCUMENTS.lists);
        expect(markdownBlocks(first, DOCUMENTS.code).blocks).toEqual(markdownBlocks(null, DOCUMENTS.code).blocks);
        expect(markdownBlocks(first, '').blocks.map((block) => block.text)).toEqual(['']);
    });

    it('follow the raw HTML that ends where it says, and nothing else', () => {
        expect(rawHtmlOpen([], '<div class="a > b"><b>x</b><br>')).toEqual(['div']);
        expect(rawHtmlOpen(['div'], '</div>')).toEqual([]);
        expect(rawHtmlOpen([], '<!-- a note -->')).toEqual([]);
        for (const html of ['<table>', '</b>', '<div', '<!-- <b> -->', '<![CDATA[x]]>', '<svg>', '<x-y>']) expect(rawHtmlOpen([], html), html).toBeNull();
        expect(rawHtmlOpen(['b', 'i'], '</b>')).toBeNull();
    });
});

describe('ChatMarkdown while an answer is written', () => {
    const mount = () => {
        const host = document.createElement('div');
        const root = createRoot(host);
        const draw = (content: string, streaming: boolean) => act(async () => root.render(
            <WithWords><Fragment><ChatMarkdown content={content} allowImageSrc={nothing} streaming={streaming} /></Fragment></WithWords>,
        ));
        return { host, draw, done: () => act(() => root.unmount()) };
    };

    it('keeps the code of the answer on the page as more comes and when it ends', async () => {
        const { host, draw, done } = mount();
        const code = '```js\nconst a = 1;\nconst b = 2;\n```';
        await draw(`One\n\n${code.slice(0, 20)}`, true);
        const block = host.querySelector('.chat-md-code-block');
        expect(block).not.toBeNull();
        await draw(`One\n\n${code}\n\nTwo`, true);
        await draw(`One\n\n${code}\n\nTwo\n\n- three\n`, true);
        await draw(`One\n\n${code}\n\nTwo\n\n- three\n`, false);
        expect(host.querySelector('.chat-md-code-block')).toBe(block);
        expect(host.querySelector('.chat-md')!.children).toHaveLength(4);
        await done();
    });

    it('ends as the whole document draws it, with its links and its footnotes joined', async () => {
        for (const document of [...Object.values(DOCUMENTS), LINKED]) {
            const { host, draw, done } = mount();
            for (let length = 1; length < document.length; length += 7) await draw(document.slice(0, length), true);
            await draw(document, true);
            await draw(document, false);
            const fresh = mount();
            await fresh.draw(document, false);
            expect(host.innerHTML).toBe(fresh.host.innerHTML);
            await fresh.done();
            await done();
        }
    }, 60_000);

    it('draws what runs the parser out of stack as its text', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { host, draw, done } = mount();
        const deep = `${'<div>'.repeat(20_000)}x`;
        await draw(deep, true);
        expect(host.textContent).toContain('x');
        await done();
        error.mockRestore();
    }, 60_000);
});
