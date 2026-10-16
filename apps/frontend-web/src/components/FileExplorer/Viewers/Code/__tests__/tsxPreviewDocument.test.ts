// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { buildTsxPreviewDocument } from '../tsxPreviewDocument';

// security-review-fixes-2026-10-10.md SD-82: the file's own code runs in the frame,
// so the document it runs in says what the frame may load.

const ORIGIN = 'https://rag.example';
const ERROR_TEXT = 'The runtime could not be loaded.';

const policyOf = (html: string) => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const meta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]');
    return { doc, content: meta?.getAttribute('content') ?? '', first: doc.head.firstElementChild };
};

const directives = (policy: string) =>
    new Map(policy.split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
        const [name, ...sources] = part.split(/\s+/);
        return [name, sources] as const;
    }));

describe('buildTsxPreviewDocument', () => {
    const html = buildTsxPreviewDocument('export default function App() { return <b>hi</b>; }', ERROR_TEXT, ORIGIN);

    it('starts with the policy, before any element that loads something', () => {
        const { first } = policyOf(html);
        expect(first?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
        expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<script'));
        expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<style'));
    });

    it('allows scripts inline and from the runtime folder of this origin only', () => {
        const rules = directives(policyOf(html).content);
        expect(rules.get('script-src')).toEqual(["'unsafe-inline'", `${ORIGIN}/libs/tsx-preview/`]);
        // The import map points at that folder.
        expect(html).toContain('"/libs/tsx-preview/react.js"');
    });

    it('lets nothing out: no fetch, socket, form, base, nested frame or remote media', () => {
        const rules = directives(policyOf(html).content);
        expect(rules.get('default-src')).toEqual(["'none'"]);
        // connect-src is not listed, so it takes default-src: 'none'.
        expect(rules.has('connect-src')).toBe(false);
        for (const name of ['img-src', 'media-src', 'font-src', 'style-src', 'frame-src']) {
            expect(rules.get(name)?.some((source) => /^(https?:|\*|\/\/|ws)/.test(source)), name).toBe(false);
        }
        expect(rules.get('img-src')).toEqual(['data:', 'blob:']);
        expect(rules.get('form-action')).toEqual(["'none'"]);
        expect(rules.get('base-uri')).toEqual(["'none'"]);
        expect(policyOf(html).content).not.toMatch(/unsafe-eval|\*/);
    });

    it('still has the runtime error timer and the module that renders the component', () => {
        expect(html).toContain('__runtimeTimer');
        expect(html).toContain('<script type="module">');
        expect(html).toContain('createRoot');
    });

    it('gives the document for a file that does not compile a policy with no scripts, and shows the message as text', () => {
        const broken = buildTsxPreviewDocument('const = <div></p', ERROR_TEXT, ORIGIN);
        const { content, doc } = policyOf(broken);
        expect(content).not.toContain('script-src');
        expect(content).toContain("default-src 'none'");
        expect(doc.querySelector('pre')?.textContent?.length).toBeGreaterThan(0);
        expect(doc.querySelector('script')).toBeNull();
    });

    it('does not read markup in a compile error as markup', () => {
        const broken = buildTsxPreviewDocument('const x = <img src=x onerror=alert(1)', ERROR_TEXT, ORIGIN);
        expect(policyOf(broken).doc.querySelector('img')).toBeNull();
    });
});
