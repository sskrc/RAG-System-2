// @vitest-environment jsdom
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import gerberToSvg from 'gerber-to-svg';
import pcbStackup from 'pcb-stackup';
import { zipSync, strToU8 } from 'fflate';
import { renderVegaSpec } from '../../components/FileExplorer/Viewers/Specialized/dataEngine/vegaRender';
import { parseTwee, twineToDot } from '../../components/FileExplorer/Viewers/Specialized/twine/parse';
import { readUml, umlToDot } from '../../components/FileExplorer/Viewers/Specialized/dataModel/uml';
import { parseFritzing } from '../../components/FileExplorer/Viewers/Specialized/circuitFab/fritzing';
import { sanitizeSvgElement, sanitizeSvgMarkup } from '../svgSanitize';

// What the drawing libraries behind the callers really write must come through
// the allow list whole: a name missing from it takes a layer away without a
// word (see the `xmlns:xlink` note in svgSanitize.ts).

/** Every element, attribute and style property of a tree, with how often each occurs. */
const inventory = (root: Element): Record<string, number> => {
    const count: Record<string, number> = {};
    const add = (key: string) => { count[key] = (count[key] ?? 0) + 1; };
    for (const el of root.querySelectorAll('*')) {
        add(`<${el.localName}>`);
        for (const attr of Array.from(el.attributes)) {
            if (attr.name === 'xmlns' || attr.prefix === 'xmlns') continue;
            add(`${el.localName}@${attr.localName}`);
            if (attr.localName === 'style') for (const d of attr.value.split(';')) if (d.trim()) add(`style ${d.split(':')[0].trim()}`);
        }
    }
    return count;
};

const parse = (inner: string): Element => {
    const doc = new DOMParser().parseFromString(
        `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${inner}</svg>`, 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    return doc.documentElement;
};

const expectWhole = (inner: string, needs: string[], dropped: string[] = []) => {
    const before = inventory(parse(inner));
    for (const key of dropped) { expect(before, key).toHaveProperty([key]); delete before[key]; }
    expect(inventory(parse(sanitizeSvgMarkup(inner)))).toEqual(before);
    for (const need of needs) expect(before, need).toHaveProperty([need]);
};

const innerSvg = (svg: string): string => svg.replace(/<\?xml[^>]*\?>/g, '').replace(/<svg\b[^>]*>/i, '').replace(/<\/svg>\s*$/i, '');

const COPPER = '%FSLAX24Y24*%\n%MOIN*%\n%ADD10C,0.05*%\n%ADD11R,0.06X0.08*%\n%LPD*%\nD10*\nX0Y0D02*\nX10000Y0D01*\nD11*\nX5000Y5000D03*\n'
    + 'G36*\nX0Y0D02*\nX2000Y0D01*\nX2000Y2000D01*\nX0Y0D01*\nG37*\n%LPC*%\nD10*\nX5000Y5000D03*\nM02*\n';
const OUTLINE = '%FSLAX24Y24*%\n%MOIN*%\n%ADD10C,0.01*%\nD10*\nX-1000Y-1000D02*\nX11000Y-1000D01*\nX11000Y7000D01*\nX-1000Y7000D01*\nX-1000Y-1000D01*\nM02*\n';

const graphviz = async (dot: string): Promise<SVGSVGElement> => {
    const { instance } = await import('@viz-js/viz');
    return (await instance()).renderSVGElement(dot);
};

/** The drawing of `dot` is the same tree before and after. */
const expectGraphWhole = async (dot: string) => {
    const svg = await graphviz(dot);
    const before = inventory(svg);
    expect(before['<g>']).toBeGreaterThan(0);
    expect(inventory(sanitizeSvgElement(svg))).toEqual(before);
    return svg;
};

describe('the drawings the callers clean come through whole', () => {
    it('a Gerber layer (gerber-to-svg)', async () => {
        const svg = await new Promise<string>((resolve, reject) => {
            gerberToSvg(Readable.from([COPPER]) as never, 'layer', (error: Error | null, out: string) => (error ? reject(error) : resolve(out)));
        });
        expectWhole(innerSvg(svg), ['use@href', '<mask>', '<defs>', '<path>']);
    });

    it('a stacked board (pcb-stackup); its <style> is the one thing left out', async () => {
        const board = await pcbStackup([
            { filename: 'board-F_Cu.gtl', gerber: COPPER }, { filename: 'board-F_Mask.gts', gerber: COPPER },
            { filename: 'board-F_SilkS.gto', gerber: OUTLINE }, { filename: 'board-Edge_Cuts.gm1', gerber: OUTLINE },
        ], { id: 'stack' });
        expectWhole(innerSvg(board.top.svg), ['use@href', '<clipPath>', '<mask>'], ['<style>']);
    });

    it('a Vega chart with text, gradients, clips and symbols', async () => {
        const { markup } = await renderVegaSpec(JSON.stringify({
            $schema: 'https://vega.github.io/schema/vega-lite/v5.json',
            title: 'T',
            data: { values: [{ a: 'x', b: 1 }, { a: 'y', b: 3 }] },
            layer: [
                { mark: { type: 'bar', clip: true, cursor: 'pointer', color: { gradient: 'linear', stops: [{ offset: 0, color: 'red' }, { offset: 1, color: 'blue' }] } } },
                { mark: { type: 'text', fontWeight: 'bold', blend: 'multiply' }, encoding: { text: { field: 'b' } } },
                { mark: { type: 'point', shape: 'diamond' }, encoding: { color: { field: 'a' } } },
            ],
            encoding: { x: { field: 'a', type: 'nominal' }, y: { field: 'b', type: 'quantitative' } },
        }), 'a.vl.json');
        expectWhole(markup.slice(markup.indexOf('<svg')), ['<linearGradient>', '<stop>', '<clipPath>', '<text>', 'g@role']);
    });

    it('a graph with clusters, links, gradients, styles and records (Graphviz, Nuke)', async () => {
        const svg = await expectGraphWhole(
            'digraph { bgcolor="#ffffff"; subgraph cluster_a { label=A; style="filled,rounded"; fillcolor="red:blue"; a [URL="https://example.com/" tooltip="t"]; }'
            + ' b [shape=record label="<p> x|y" style=dashed]; c [style=radial fillcolor="red:blue"]; d [label=<<b>B</b><i>i</i><sub>s</sub>>];'
            + ' a -> b:p [label="e" style=dotted color="red:green"]; b -> c; c -> d; }');
        // NukePreview finds its nodes by class and names them by <title>.
        expect(svg.querySelectorAll('g.node > title')).toHaveLength(4);
        expect(svg.querySelector('a')).not.toBeNull();
        expect(svg.querySelector('linearGradient')).not.toBeNull();
    });

    it('a Twine map and a UML diagram', async () => {
        await expectGraphWhole(twineToDot(parseTwee(':: Start\n[[Next]]\n\n:: Next [t]\n[[Nowhere]]\n')).dot);
        const uml = readUml('<xmi:XMI xmi:version="2.1" xmlns:xmi="http://schema.omg.org/spec/XMI/2.1" xmlns:uml="http://schema.omg.org/spec/UML/2.1"><uml:Model xmi:id="m" name="M">'
            + '<packagedElement xmi:type="uml:Class" xmi:id="a" name="A"><ownedAttribute xmi:id="x" name="x"/></packagedElement>'
            + '<packagedElement xmi:type="uml:Class" xmi:id="b" name="B"><generalization xmi:id="g" general="a"/></packagedElement></uml:Model></xmi:XMI>');
        await expectGraphWhole(umlToDot(uml, null).dot);
    });

    it("a Fritzing part drawn in Inkscape: the paint in its styles stays, the editor's own data does not", () => {
        const part = '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"'
            + ' xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"'
            + ' width="1in" height="1in" viewBox="0 0 72 72" version="1.1"><sodipodi:namedview pagecolor="#ffffff"/>'
            + '<defs><linearGradient id="g"><stop offset="0" style="stop-color:#ff0000;stop-opacity:1"/></linearGradient></defs>'
            + '<g id="breadboard" inkscape:label="b"><path id="connector0pin" d="M0 0h9" style="fill:url(#g);fill-rule:evenodd;stroke:#000000;stroke-width:1px;stroke-linecap:butt;-inkscape-stroke:none"/>'
            + '<text x="1" y="2" style="font-size:12px;font-family:\'Droid Sans\';text-anchor:middle" xml:space="preserve"><tspan sodipodi:role="line">U1</tspan></text>'
            + '<use xlink:href="#connector0pin" transform="translate(3)"/></g></svg>';
        const doc = parseFritzing('p.fzpz', zipSync({
            'part.p.fzp': strToU8('<?xml version="1.0"?><module moduleId="m"><title>T</title></module>'),
            'svg.breadboard.p.svg': strToU8(part),
        }));
        const out = sanitizeSvgMarkup(doc.images![0].markup);
        expect(out).toContain('fill:url(#g);fill-rule:evenodd;stroke:#000000;stroke-width:1px;stroke-linecap:butt');
        expect(out).toContain('stop-color:#ff0000;stop-opacity:1');
        expect(out).toContain("font-family:'Droid Sans'");
        for (const kept of ['viewBox="0 0 72 72"', 'width="1in"', '<tspan', 'translate(3)', ':href="#connector0pin"']) expect(out).toContain(kept);
        expect(out).not.toContain('namedview');
    });
});
