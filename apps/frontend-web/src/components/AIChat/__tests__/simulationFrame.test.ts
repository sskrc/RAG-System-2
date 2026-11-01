import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { backendSource } from '../../../__tests__/backendSource';
import { checkSimulationHtml, SIMULATION_MAX_CHARS } from '../useSimulationHtml';

// The chat's simulations run a page the model wrote (create_simulation), so
// what keeps one from reaching the network, the session or the app is the
// frame it runs in: a sandbox with an opaque origin, under a policy that
// loads nothing and connects nowhere.

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const policies = read('../../../../../../deploy/content-security-policies.env');
const page = read('../../../../public/simulation-frame.html');
const hostPage = read('../../../../public/simulation-host.html');
const hostScript = read('../../../../public/simulation-host.js');
const card = read('../SimulationCard.tsx');
const tool = backendSource('harness/src/simulation.rs');

const policyOf = (name: string) => {
    const line = policies.split('\n').find((l) => l.startsWith(`${name}=`));
    if (!line) throw new Error(`deploy/content-security-policies.env does not define ${name}`);
    return line.slice(name.length + 1).replace(/^"|"$/g, '');
};
const directives = (policy: string) => policy.split(';').map((d) => d.trim()).filter(Boolean);

describe('the simulation frame', () => {
    const served = directives(policyOf('SIMULATION_FRAME_CONTENT_SECURITY_POLICY'));

    it('is a sandbox that connects nowhere and loads nothing', () => {
        expect(served[0]).toBe('sandbox allow-scripts');
        expect(served).toContain("default-src 'none'");
        // No directive widens what default-src closed: no connect, frame, object, worker, manifest.
        for (const open of ['connect-src', 'frame-src', 'child-src', 'object-src', 'worker-src', 'manifest-src', 'prefetch-src', 'navigate-to']) {
            expect(served.some((d) => d.startsWith(`${open} `)), open).toBe(false);
        }
        // Scripts and styles are the page's own, and what it draws comes from itself.
        expect(served).toContain("script-src 'unsafe-inline'");
        expect(served).toContain("style-src 'unsafe-inline'");
        expect(served).toContain('img-src data: blob:');
        // Nothing but data: and blob: is named as a source anywhere, and no host.
        expect(served.join(' ')).not.toMatch(/https?:|\*|'self'/);
        expect(served).toContain("form-action 'none'");
        expect(served).toContain("base-uri 'none'");
        // A sandbox that keeps the opaque origin, and gives no popups, forms or top navigation.
        expect(served[0]).not.toMatch(/allow-same-origin|allow-popups|allow-forms|allow-top-navigation|allow-modals/);
    });

    it('carries the same policy in its page, less what a meta cannot say', () => {
        const meta = page.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
        expect(meta).toBeDefined();
        expect(directives(meta!)).toEqual(served.filter((d) => !d.startsWith('sandbox')));
    });

    it('takes a document only from the page that framed it, up to the tool\'s limit', () => {
        expect(page).toContain('event.source !== window.parent');
        expect(page).toContain("data.type !== 'preview-frame:load'");
        expect(page).toContain(`MAX_CHARS = ${SIMULATION_MAX_CHARS / 1024} * 1024`);
        expect(tool).toContain(`SIMULATION_MAX_BYTES: usize = ${SIMULATION_MAX_CHARS / 1024} * 1024`);
        // The only script is the one that waits for the document.
        expect([...page.matchAll(/<script/g)]).toHaveLength(1);
    });

    it('is framed by the host page, in a sandbox that leaves out allow-same-origin', () => {
        expect(hostScript).toContain("frame.setAttribute('sandbox', 'allow-scripts')");
        expect(hostScript).toContain("frame.setAttribute('src', '/simulation-frame.html')");
        expect(hostScript).not.toContain('allow-same-origin');
        // Only the page that framed the frame can hand it a document.
        expect(page).toContain('event.source !== window.parent');
    });
});

describe('the simulation host page', () => {
    const served = directives(policyOf('SIMULATION_HOST_CONTENT_SECURITY_POLICY'));

    it('keeps the frame from being sent to another address, which only the page that holds it can', () => {
        expect(served[0]).toBe('sandbox allow-scripts');
        expect(served).toContain("default-src 'none'");
        expect(served).toContain("frame-src 'self'");
        // Its own script and nothing else; no connection, no other frame sources.
        expect(served).toContain("script-src 'self'");
        for (const open of ['connect-src', 'child-src', 'object-src', 'worker-src', 'img-src']) {
            expect(served.some((d) => d.startsWith(`${open} `)), open).toBe(false);
        }
        expect(served.join(' ')).not.toMatch(/https?:|\*/);
        expect(served[0]).not.toMatch(/allow-same-origin|allow-popups|allow-forms|allow-top-navigation/);
    });

    it('carries the same policy in its page, less what a meta cannot say', () => {
        const meta = hostPage.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
        expect(meta).toBeDefined();
        expect(directives(meta!)).toEqual(served.filter((d) => !d.startsWith('sandbox') && !d.startsWith('frame-ancestors')));
    });

    it('is the page the card frames, in a sandbox without allow-same-origin', () => {
        expect(card).toContain('src="/simulation-host.html"');
        expect(card).toContain('sandbox="allow-scripts"');
        expect(card).not.toContain('allow-same-origin');
        expect(hostPage).toContain('<script src="/simulation-host.js">');
        expect([...hostPage.matchAll(/<script/g)]).toHaveLength(1);
    });

    it('takes a document only from the page that framed it, and sends up only what the page says under simulation: types', () => {
        expect(hostScript).toContain('event.source !== window.parent || event.origin !== window.location.origin');
        expect(hostScript).toContain("said.type.indexOf('simulation:') === 0");
    });
});

describe('checkSimulationHtml', () => {
    it('takes a page within the limit and refuses the rest', () => {
        expect(checkSimulationHtml('<p>x</p>')).toEqual({ status: 'ready', html: '<p>x</p>' });
        expect(checkSimulationHtml('a'.repeat(SIMULATION_MAX_CHARS))).toMatchObject({ status: 'ready' });
        expect(checkSimulationHtml('a'.repeat(SIMULATION_MAX_CHARS + 1))).toEqual({ status: 'error' });
        expect(checkSimulationHtml('')).toEqual({ status: 'error' });
        expect(checkSimulationHtml(null)).toEqual({ status: 'error' });
    });
});
