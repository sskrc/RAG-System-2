// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitizeSvgElement, sanitizeSvgMarkup } from '../svgSanitize';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

describe('sanitizeSvgElement', () => {
    it('drops javascript: links and handlers from a rendered graph, keeps ordinary links', () => {
        const svg = document.createElementNS(SVG_NS, 'svg');
        const bad = document.createElementNS(SVG_NS, 'a');
        bad.setAttributeNS(XLINK_NS, 'xlink:href', 'javascript:void(0)');
        bad.setAttribute('onclick', 'void(0)');
        const good = document.createElementNS(SVG_NS, 'a');
        good.setAttributeNS(XLINK_NS, 'xlink:href', 'https://example.com/');
        svg.append(bad, good, document.createElementNS(SVG_NS, 'script'));

        sanitizeSvgElement(svg);

        expect(bad.getAttribute('xlink:href')).toBeNull();
        expect(bad.getAttribute('onclick')).toBeNull();
        expect(good.getAttribute('xlink:href')).toBe('https://example.com/');
        expect(svg.querySelector('script')).toBeNull();
    });

    it('cleans the root element itself too', () => {
        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('onload', 'void(0)');
        sanitizeSvgElement(svg);
        expect(svg.getAttribute('onload')).toBeNull();
    });
});

describe('sanitizeSvgMarkup', () => {
    it('still keeps xlink references to local defs', () => {
        const out = sanitizeSvgMarkup('<defs><circle id="p" r="1"/></defs><use xlink:href="#p"/>');
        // jsdom writes the xlink prefix as ns1; browsers keep `xlink:`.
        expect(out).toMatch(/:href="#p"/);
    });
});
