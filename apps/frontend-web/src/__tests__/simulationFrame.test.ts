import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { chatDir } from './sourceRoots';

// The chat's designs run a page the model wrote (design_create), so
// what keeps one from reaching the session or the app is the frame it runs in:
// a sandbox with an opaque origin, under a policy that loads only the scripts,
// styles, fonts and pictures of https: addresses (html-external-scripts-2026-12-11.md)
// and opens no connection of its own kind (WebRTC aside: the policy file says). The pages are the chat's
// (`src/chat/assets/`), the policy is
// the app's (`deploy/`, Caddy sends it), and the app puts the pages in its bundle
// and names the host page to the chat (`simulationPage` of useRagChatHost.ts):
// this holds the pages, the policy and the app's side together.

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const readChat = (relative: string) => readFileSync(join(chatDir, relative), 'utf8');
const policies = read('../../../../deploy/content-security-policies.env');
const page = readChat('assets/simulation-frame.html');
const hostPage = readChat('assets/simulation-host.html');
const hostScript = readChat('assets/simulation-host.js');
const card = readChat('SimulationCard.tsx');
// The frame's sandbox is written once, in the chat's SandboxFrame (a card cannot pass one in).
const sandboxFrame = readChat('ui/SandboxFrame.tsx');
const sandboxMessage = readChat('ui/sandboxMessage.ts');
const viteConfig = read('../../vite.config.ts');
const ragHost = read('../components/RagSystemChat/useRagChatHost.ts');
const limit = sandboxMessage.match(/SANDBOX_DOCUMENT_MAX_CHARS = (\d+) \* 1024 \* 1024;/)?.[1];

const policyOf = (name: string) => {
    const line = policies.split('\n').find((l) => l.startsWith(`${name}=`));
    if (!line) throw new Error(`deploy/content-security-policies.env does not define ${name}`);
    return line.slice(name.length + 1).replace(/^"|"$/g, '');
};
const directives = (policy: string) => policy.split(';').map((d) => d.trim()).filter(Boolean);

describe('the simulation frame', () => {
    const served = directives(policyOf('SIMULATION_FRAME_CONTENT_SECURITY_POLICY'));

    it('is a sandbox that loads only https scripts, styles, fonts and pictures and opens no connection of its own kind (WebRTC is closed where the browser has the directive)', () => {
        expect(served[0]).toBe('sandbox allow-scripts');
        expect(served).toContain("default-src 'none'");
        // No directive widens what default-src closed: no connect, frame, object, worker, manifest.
        for (const open of ['connect-src', 'frame-src', 'child-src', 'object-src', 'worker-src', 'manifest-src', 'prefetch-src', 'navigate-to']) {
            expect(served.some((d) => d.startsWith(`${open} `)), open).toBe(false);
        }
        // The page's own scripts and styles, and a CDN's library over https (the owner's request, Issue #36).
        expect(served).toContain("script-src 'unsafe-inline' 'unsafe-eval' https:");
        expect(served).toContain("style-src 'unsafe-inline' https:");
        expect(served).toContain('img-src data: blob: https:');
        expect(served).toContain('font-src data: https:');
        expect(served).toContain('media-src data: blob:');
        // https: is the one scheme of the web named, and no host, no wildcard, no 'self'. (Where the app is served over
        // https, https: matches its own origin too: a request of the frame goes there without the session, the frame's
        // origin being opaque and the session cookie SameSite=Lax; html-external-scripts-2026-12-11.md.)
        expect(served.join(' ')).not.toMatch(/http:|wss?:|\*|'self'|\.[a-z]{2,}\b/);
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

    it('takes a document only from the page that framed it, up to the chat\'s limit', () => {
        expect(page).toContain('event.source !== window.parent');
        expect(page).toContain("data.type !== 'preview-frame:load'");
        // The chat's limit (`sandboxMessage.ts`: a page and the pictures put in it) is the frame's own.
        expect(limit).toBeDefined();
        expect(page).toContain(`MAX_CHARS = ${limit} * 1024 * 1024`);
        // The only script is the one that waits for the document.
        expect([...page.matchAll(/<script/g)]).toHaveLength(1);
        // The page's errors are listened for after open() (which takes the window's listeners away) and before its
        // scripts run, and told up under the one type the host page passes on (design-scripts-run-2026-12-09.md).
        expect(page.indexOf('document.open();')).toBeLessThan(page.indexOf('reportErrors();\n'));
        expect(page.indexOf('reportErrors();\n')).toBeLessThan(page.indexOf('document.write(data.html)'));
        expect(page).toContain("type: 'simulation:error'");
    });

    it('tells up the page\'s errors and not those of the browser\'s extensions (design-extension-errors-2026-12-15.md)', () => {
        const part = page.match(/\/\/ <where-errors-come-from>[\s\S]*?\/\/ <\/where-errors-come-from>/)?.[0];
        expect(part).toBeDefined();
        const { beganInExtension } = new Function(`${part}\nreturn { beganInExtension };`)() as {
            beganInExtension: (stack: unknown, skip?: number) => boolean;
        };
        // What MetaMask's script left in a design run in Chrome (the dev conversation of 2026-12-10).
        const metamask = 'i: Failed to connect to MetaMask\n    at Object.connect (chrome-extension://nkbihfbeogaeaoehlefnkodbefgpgknn/scripts/inpage.js:9:5361)';
        expect(beganInExtension(metamask)).toBe(true);
        expect(beganInExtension('connect@moz-extension://0a1b2c3d/inpage.js:9:5361\n')).toBe(true);
        expect(beganInExtension('connect@webkit-masked-url://hidden/:9:5361')).toBe(true);
        expect(beganInExtension('    at chrome-extension://bfnaelmomeimhlpmgjnjophhpkkoljpa/content.js:1:20')).toBe(true);
        // The page's own: written by document.write (<anonymous>), or a CDN's library.
        expect(beganInExtension('RangeError: Maximum call stack size exceeded\n    at minimax (<anonymous>:47:17)\n    at minimax (<anonymous>:53:12)')).toBe(false);
        expect(beganInExtension('TypeError: x\n    at f (https://cdn.jsdelivr.net/npm/three/build/three.module.js:1:2)')).toBe(false);
        // Begun in the page, through an extension that wraps what the page called: still the page's.
        expect(beganInExtension('Error: y\n    at g (<anonymous>:3:4)\n    at chrome-extension://abc/inpage.js:1:2')).toBe(false);
        // No stack says nothing of where it began: the page's.
        expect(beganInExtension(undefined)).toBe(false);
        expect(beganInExtension('plain words')).toBe(false);
        // console.error: the first frame is the frame's own wrapper, and the caller is the next.
        const viaConsole = 'Error\n    at console.error (http://localhost/simulation-frame.html:107:30)\n    at chrome-extension://abc/inpage.js:1:2';
        expect(beganInExtension(viaConsole, 1)).toBe(true);
        expect(beganInExtension('Error\n    at console.error (http://localhost/simulation-frame.html:107:30)\n    at draw (<anonymous>:12:5)', 1)).toBe(false);
        // Each of the three ways an error is told up asks.
        expect(page).toContain('if (isExtensions(event.filename) || (event.error && beganInExtension(event.error.stack))) return;');
        expect(page).toContain('if (event.reason && beganInExtension(event.reason.stack)) return;');
        expect(page).toContain('if (!beganInExtension(new Error().stack, 1)) {');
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

    it('is served by the app: the chat has the three pages in its `assets/`, the bundle holds them, and the chat is told where the host page is', () => {
        const names = readdirSync(join(chatDir, 'assets')).filter((name) => name.startsWith('simulation-')).sort();
        expect(names).toEqual(['simulation-frame.html', 'simulation-host.html', 'simulation-host.js']);
        expect(viteConfig).toContain("const SIMULATION_PAGES = ['simulation-host.html', 'simulation-host.js', 'simulation-frame.html'] as const");
        expect(viteConfig).toContain('./src/chat/assets/${name}');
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
