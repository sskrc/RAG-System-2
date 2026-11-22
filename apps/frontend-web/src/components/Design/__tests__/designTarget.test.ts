// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { describeTarget } from '../designTarget';

const page = () => new DOMParser().parseFromString(`<body>
<section data-design-id="hero"><div><h1>大きな見出し</h1><p>一つ目</p><p>二つ目の段落はとても長い${'あ'.repeat(100)}</p></div></section>
<footer><ul><li>a</li><li id="last">b</li></ul></footer></body>`, 'text/html');

describe('what the canvas says of an element', () => {
    it('names the element from its nearest mark, with the start of its words', () => {
        const doc = page();
        const second = doc.querySelectorAll('p')[1];
        const target = describeTarget(second);
        expect(target.designId).toBe('hero');
        expect(target.selector).toBe('section[data-design-id="hero"] > div > p:nth-of-type(2)');
        expect(doc.querySelector(target.selector)).toBe(second);
        expect(target.excerpt.endsWith('…')).toBe(true);
        expect(target.excerpt.length).toBe(81);
    });

    it('stops at an id, and reads an element no mark holds from the body', () => {
        const doc = page();
        expect(describeTarget(doc.getElementById('last')!).selector).toBe('#last');
        const first = doc.querySelector('li')!;
        const target = describeTarget(first);
        expect(target.designId).toBeNull();
        expect(target.selector).toBe('footer > ul > li:nth-of-type(1)');
        expect(doc.querySelector(target.selector)).toBe(first);
    });
});
