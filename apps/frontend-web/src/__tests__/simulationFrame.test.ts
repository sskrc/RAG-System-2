import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { packageRoot } from './sourceRoots';

// The chat's simulations run a page the model wrote (create_simulation), so
// what keeps one from reaching the network, the session or the app is the
// frame it runs in: a sandbox with an opaque origin, under a policy that
// loads nothing and opens no connection of its own kind (WebRTC aside: the policy file says). The pages are the chat package's
// (its `assets/`, handed out through its exports table; the install puts the package in node_modules), the policy is
// the app's (`deploy/`, Caddy sends it), and the app puts the pages in its bundle
// and names the host page to the chat (`simulationPage` of useRagChatHost.ts):
// this holds the pages, the policy and the app's side together.

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const chatRoot = packageRoot('@sskrc/chat-ui', 'assets/simulation-frame.html');
const readChat = (relative: string) => readFileSync(join(chatRoot, relative), 'utf8');
const policies = read('../../../../deploy/content-security-policies.env');
const page = readChat('assets/simulation-frame.html');
const hostPage = readChat('assets/simulation-host.html');
const hostScript = readChat('assets/simulation-host.js');
const card = readChat('src/SimulationCard.tsx');
// The frame's sandbox is written once, in the chat's SandboxFrame (a card cannot pass one in).
const sandboxFrame = readChat('src/ui/SandboxFrame.tsx');
const sandboxMessage = readChat('src/ui/sandboxMessage.ts');
const packageManifest = JSON.parse(readChat('package.json')) as { exports: Record<string, string> };
const viteConfig = read('../../vite.config.ts');
const ragHost = read('../components/RagSystemChat/useRagChatHost.ts');
const limit = readChat('src/useSimulationHtml.ts').match(/SIMULATION_MAX_CHARS = (\d+) \* 1024;/)?.[1];

const policyOf = (name: string) => {
    const line = policies.split('\n').find((l) => l.startsWith(`${name}=`));
    if (!line) throw new Error(`deploy/content-security-policies.env does not define ${name}`);
    return line.slice(name.length + 1).replace(/^"|"$/g, '');
};
const directives = (policy: string) => policy.split(';').map((d) => d.trim()).filter(Boolean);

describe('the simulation frame', () => {
    const served = directives(policyOf('SIMULATION_FRAME_CONTENT_SECURITY_POLICY'));

    it('is a sandbox that loads nothing and opens no connection of its own kind (WebRTC is closed where the browser has the directive)', () => {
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
        // WebRTC is the one way out default-src does not close (U-1: a datagram left the frame in Chrome 139); the directive
        // that closes it is in the policy, for the browsers that have it.
        expect(served).toContain("webrtc 'block'");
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
        // The chat's limit (`useSimulationHtml.ts`) is the frame's own.
        expect(limit).toBeDefined();
        expect(page).toContain(`MAX_CHARS = ${limit} * 1024`);
        // The only script is the one that waits for the document.
        expect([...page.matchAll(/<script/g)]).toHaveLength(1);
    });

    it('is framed by the host page, in a sandbox that leaves out allow-same-origin', () => {
        expect(hostScript).toContain("frame.setAttribute('sandbox', 'allow-scripts')");
        // Beside this page, whatever directory it is served in.
        expect(hostScript).toContain("frame.setAttribute('src', 'simulation-frame.html')");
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
        // The card frames the address the app gave it, and has none of its own.
        expect(card).toContain('src={simulationPage}');
        expect(card).not.toContain('/simulation-host.html"');
        expect(card).toContain('<SandboxFrame');
        expect(card).not.toContain('sandbox=');
        expect(sandboxFrame).toContain('sandbox={SANDBOX_ATTRIBUTE}');
        // The one place the sandbox is written is `allow-scripts` and nothing added (their comments name allow-same-origin to say it is left out).
        expect(sandboxMessage).toContain("SANDBOX_ATTRIBUTE = 'allow-scripts';");
        expect(hostPage).toContain('<script src="simulation-host.js">');
        expect([...hostPage.matchAll(/<script/g)]).toHaveLength(1);
    });

    it('is served by the app: the package hands the three pages out, the bundle holds them, and the chat is told where the host page is', () => {
        const names = Object.keys(packageManifest.exports).filter((key) => key.startsWith('./assets/simulation-')).map((key) => key.replace('./assets/', '')).sort();
        expect(names).toEqual(['simulation-frame.html', 'simulation-host.html', 'simulation-host.js']);
        expect(viteConfig).toContain("const SIMULATION_PAGES = ['simulation-host.html', 'simulation-host.js', 'simulation-frame.html'] as const");
        expect(viteConfig).toContain('@sskrc/chat-ui/assets/${name}');
        expect(ragHost).toContain("const SIMULATION_PAGE = '/simulation-host.html'");
        expect(ragHost).toContain('simulationPage: SIMULATION_PAGE');
        // No copy of them is kept in the app's own public/.
        for (const name of names) expect(existsSync(fileURLToPath(new URL(`../../public/${name}`, import.meta.url))), name).toBe(false);
    });

    it('takes a document only from the page that framed it, and sends up only what the page says under simulation: types', () => {
        expect(hostScript).toContain('event.source !== window.parent || event.origin !== window.location.origin');
        expect(hostScript).toContain("said.type.indexOf('simulation:') === 0");
    });
});
