// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// security-review-2026-10-12.md SE-47: Netron runs on the app's origin, and
// netron-hardening.patch (PA-193) decided that a string out of a model file
// never reaches innerHTML as markup. Three sinks were left: the 'code' and
// 'bold' styles of TextView (the tensor sidebar's type, shape, denotation and
// stride), the body of TensorView (a string array of a .npy file), and
// DocumentationSidebar (the name, attribute names, input and output names of an
// ONNX function). Each test gives the sink a string that names an element and
// looks for that element in the DOM.

// vitest runs from apps/frontend-web (the jsdom environment has no file: import.meta.url).
const read = (relative: string) => readFileSync(resolve(process.cwd(), relative), 'utf8');
const NETRON = 'public/netron/';
const VIEW = resolve(process.cwd(), NETRON, 'view.js');

const MARK = (id: string) => `<i id="${id}">x</i>`;
const STYLE = (id: string) => `<style id="${id}">body{display:none}</style>`;
const FRAME = (id: string) => `<iframe id="${id}" src="/netron/index.html"></iframe>`;

type Netron = {
    TensorSidebar: new (context: unknown, value: unknown) => { render(): unknown; element: HTMLElement };
};

const load = async (): Promise<Netron> => {
    return (await import(/* @vite-ignore */ VIEW)) as Netron;
};

const context = () => ({ host: { document, window, type: 'Browser', save: undefined } });

const tensorSidebar = async (initializer: Record<string, unknown>) => {
    const { TensorSidebar } = await load();
    const value = { name: 'w', value: [{ name: 'w', initializer }] };
    const sidebar = new TensorSidebar(context(), value);
    sidebar.render();
    return sidebar.element;
};

const tensor = (overrides: Record<string, unknown> = {}) => ({
    name: 'w',
    type: { dataType: 'float32', shape: { dimensions: [2, 2] }, toString: () => 'float32[2,2]' },
    encoding: '|',
    values: [1, 2, 3, 4],
    ...overrides,
});

describe('the tensor sidebar (TextView code and bold styles)', () => {
    it('shows a shape dimension as text', async () => {
        const element = await tensorSidebar(
            tensor({ type: { dataType: 'float32', shape: { dimensions: [MARK('shape-mark'), STYLE('shape-style')] } } }),
        );
        expect(element.querySelector('#shape-mark')).toBeNull();
        expect(element.querySelector('#shape-style')).toBeNull();
        expect(element.textContent).toContain('<i id="shape-mark">x</i>');
    });

    it('shows the data type, the denotation and the stride as text', async () => {
        const element = await tensorSidebar(
            tensor({
                type: {
                    dataType: MARK('type-mark'),
                    shape: { dimensions: [2] },
                    denotation: FRAME('denotation-frame'),
                },
                stride: [MARK('stride-mark')],
            }),
        );
        expect(element.querySelector('#type-mark')).toBeNull();
        expect(element.querySelector('#denotation-frame')).toBeNull();
        expect(element.querySelector('#stride-mark')).toBeNull();
        expect(element.querySelector('iframe')).toBeNull();
    });
});

describe('the tensor value (TensorView)', () => {
    it('shows the elements of a string array as text', async () => {
        const element = await tensorSidebar(
            tensor({
                type: { dataType: 'string', shape: { dimensions: [2] }, toString: () => 'string[2]' },
                values: [MARK('value-mark'), STYLE('value-style')],
            }),
        );
        const buttons = element.querySelectorAll<HTMLElement>('.sidebar-item-value-expander');
        expect(buttons.length).toBeGreaterThan(0);
        for (const button of buttons) button.click();
        const pre = element.querySelector('pre');
        expect(pre).not.toBeNull();
        expect(pre!.textContent).toContain('value-mark');
        expect(element.querySelector('#value-mark')).toBeNull();
        expect(element.querySelector('#value-style')).toBeNull();
    });
});

describe('the documentation sidebar', () => {
    // View.showDefinition is how a function's definition reaches the sidebar
    // (the ƒ of a node); DocumentationSidebar itself is not exported.
    const render = async (source: Record<string, unknown>) => {
        const { View } = (await import(/* @vite-ignore */ VIEW)) as {
            View: { prototype: { showDefinition(this: unknown, type: unknown): Promise<void> } };
        };
        let pushed: { render(): unknown; element: HTMLElement } | undefined;
        const view = {
            host: { document, window, type: 'Browser' },
            _host: { document, window, type: 'Browser', openURL: () => undefined },
            _sidebar: { push: (sidebar: typeof pushed) => { pushed = sidebar; } },
        };
        await View.prototype.showDefinition.call(view, { type: 'function', ...source });
        expect(pushed).toBeDefined();
        pushed!.render();
        return pushed!.element;
    };

    it('shows the name, the attribute names and the input and output names of a function as text', async () => {
        const element = await render({
            name: MARK('fn-name'),
            attributes: [{ name: STYLE('attr-name'), type: MARK('attr-type') }],
            inputs: [{ name: FRAME('input-name'), type: MARK('input-type'), option: MARK('input-option') }],
            outputs: [{ name: MARK('output-name'), type: MARK('output-type') }],
            inputs_range: MARK('inputs-range'),
            outputs_range: MARK('outputs-range'),
            type_constraints: [{ type_param_str: MARK('tc-param'), allowed_type_strs: [MARK('tc-allowed')], description: MARK('tc-desc') }],
            examples: [{ summary: MARK('ex-summary'), code: MARK('ex-code') }],
        });
        for (const id of [
            'fn-name', 'attr-name', 'attr-type', 'input-name', 'input-type', 'input-option',
            'output-name', 'output-type', 'inputs-range', 'outputs-range', 'tc-param', 'tc-allowed',
            'tc-desc', 'ex-summary', 'ex-code',
        ]) {
            expect(element.querySelector(`#${id}`), id).toBeNull();
        }
        expect(element.querySelector('iframe')).toBeNull();
        expect(element.querySelector('style')).toBeNull();
        expect(element.querySelector('h1')?.textContent).toContain('fn-name');
    });

    it('still shows the description the markdown generator made', async () => {
        const element = await render({ name: 'Op', summary: 'A **bold** summary', description: 'Some `code`' });
        expect(element.querySelector('p b, p strong')?.textContent).toBe('bold');
        expect(element.querySelector('p code')?.textContent).toBe('code');
    });

    // The generator leaves the text between <code>, <pre>, <kbd> and <script> tags raw
    // in an unpatched Netron, and a tag _tagRegExp does not match ('<img/src=x ...>',
    // no space after the name) is text, so it came out as an element.
    const OPENERS = ['<code>', '<kbd>', '<pre>', '<script>'];
    const PAYLOADS = [
        '<img/src=x onerror=alert(1)>',
        '<svg/onload=alert(1)>',
        "<meta/http-equiv=refresh content='0;url=//evil.example/'>",
        '<iframe/srcdoc=x>',
        '<link/rel=stylesheet href=//evil.example/x.css>',
    ];
    const ELEMENTS = 'img, svg, meta, iframe, link, script, style, object, embed, form, base';
    const hostile = OPENERS.flatMap((opener) => PAYLOADS.map((payload) => `a ${opener} ${payload}`));

    it('shows markup after an opening <code>, <kbd>, <pre> or <script> as text in the summary and the description', async () => {
        for (const text of hostile) {
            const element = await render({ name: 'Op', summary: text, description: text });
            expect(element.querySelector(ELEMENTS), text).toBeNull();
        }
    });

    it('shows markup in the description of an attribute, an input and an output as text', async () => {
        for (const text of hostile) {
            const element = await render({
                name: 'Op',
                attributes: [{ name: 'a', description: text }],
                inputs: [{ name: 'i', description: text }],
                outputs: [{ name: 'o', description: text }],
            });
            expect(element.querySelector(ELEMENTS), text).toBeNull();
        }
    });

    it('keeps the text of a code span and a code block readable', async () => {
        const element = await render({ name: 'Op', description: 'Use `a < b && c` or <code>x < y</code>' });
        expect(element.textContent).toContain('a < b && c');
        expect(element.textContent).toContain('x < y');
    });
});

describe('the sidebar title', () => {
    // view.Sidebar is not exported; the View that owns one is, and its
    // `_sidebar` is the object that sets the title of the panel.
    const open = async (title: string) => {
        document.body.innerHTML = [
            '<div id="graph"></div><div id="sidebar"><h1 id="sidebar-title"></h1>',
            '<button id="sidebar-closebutton"></button><div id="sidebar-content"></div></div>',
        ].join('');
        const { View } = (await import(/* @vite-ignore */ VIEW)) as {
            View: new (host: unknown) => { _sidebar: { open(content: unknown, title: string): void } };
        };
        const host = { document, window, type: 'Browser', environment: () => true, get: () => undefined };
        const view = new View(host);
        view._sidebar.open({ render: () => undefined, element: document.createElement('div') }, title);
        return document.getElementById('sidebar-title')!;
    };

    it('shows a title as text', async () => {
        const heading = await open(`${MARK('title-mark')}${STYLE('title-style')}`);
        expect(heading.querySelector('#title-mark')).toBeNull();
        expect(heading.querySelector('#title-style')).toBeNull();
        expect(heading.textContent).toContain('<i id="title-mark">x</i>');
    });

    it('shows the titles Netron gives its own panels', async () => {
        expect((await open('Documentation')).textContent).toBe('Documentation');
    });
});

describe('the page Netron is served as', () => {
    const setup = read('../../setup/container/80-caddy.sh');
    const policies = read('../../deploy/content-security-policies.env');
    const page = read(`${NETRON}index.html`);
    const directives = (policy: string) => policy.split(';').map((d) => d.trim()).filter(Boolean).sort();
    const header = policies
        .split('\n')
        .find((l) => l.startsWith('NETRON_CONTENT_SECURITY_POLICY='))
        ?.slice('NETRON_CONTENT_SECURITY_POLICY='.length)
        .replace(/^"|"$/g, '');
    const meta = page.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];

    it('carries a policy in the header, and the same one in its meta', () => {
        expect(header).toBeDefined();
        expect(meta).toBeDefined();
        expect(directives(meta!)).toEqual(directives(header!));
        expect(setup).toContain('  "/netron/* NETRON_CONTENT_SECURITY_POLICY"');
    });

    it('lets the page fetch and run what Netron needs and nothing else', () => {
        const served = directives(header!);
        for (const wanted of [
            "default-src 'self'",
            "script-src 'self'",
            "connect-src 'self' blob: data:",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob:",
            "frame-src 'none'",
            "form-action 'none'",
            "object-src 'none'",
            "base-uri 'self'",
        ]) {
            expect(served, wanted).toContain(wanted);
        }
        expect(served.some((d) => d.startsWith('script-src') && /unsafe-/.test(d))).toBe(false);
    });
});
