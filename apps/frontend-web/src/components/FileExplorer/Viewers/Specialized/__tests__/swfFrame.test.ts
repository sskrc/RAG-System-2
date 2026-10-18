import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The .swf preview plays in a sandboxed page of its own (SC-1). Ruffle sends a
// movie's requests through the page's fetch whatever `allowNetworking` says,
// so what keeps a movie from calling the API with the viewer's session is the
// opaque origin of that page, not Ruffle's settings.

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const setup = read('../../../../../../../../setup/container/80-caddy.sh');
const policies = read('../../../../../../../../deploy/content-security-policies.env');
const page = read('../../../../../../public/swf-frame.html');
const frameScript = read('../../../../../../public/swf-frame.js');
const preview = read('../SwfPreview.tsx');
const viteConfig = read('../../../../../../vite.config.ts');

const policyOf = (name: string) => {
    const line = policies.split('\n').find((l) => l.startsWith(`${name}=`));
    if (!line) throw new Error(`deploy/content-security-policies.env does not define ${name}`);
    return line.slice(name.length + 1).replace(/^"|"$/g, '');
};
const directives = (policy: string) => policy.split(';').map((d) => d.trim()).filter(Boolean);

describe('the .swf preview frame', () => {
    it('is served sandboxed, with the policy its own page carries', () => {
        const served = directives(policyOf('SWF_FRAME_CONTENT_SECURITY_POLICY'));
        expect(served[0]).toBe('sandbox allow-scripts');
        const meta = page.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
        expect(meta).toBeDefined();
        expect(directives(meta!)).toEqual(served.slice(1));
        expect(setup).toContain('  "/swf-frame.html SWF_FRAME_CONTENT_SECURITY_POLICY"');
    });

    it('fetches nothing but this server and runs nothing but its files', () => {
        const served = directives(policyOf('SWF_FRAME_CONTENT_SECURITY_POLICY'));
        expect(served).toContain("default-src 'none'");
        expect(served).toContain("connect-src 'self'");
        expect(served).toContain("script-src 'self' 'wasm-unsafe-eval'");
    });

    it('lets the frame read the Ruffle runtime across origins, in production and dev', () => {
        expect(setup).toContain('header /libs/ruffle/* Access-Control-Allow-Origin *');
        expect(viteConfig).toContain("server.middlewares.use('/libs/ruffle'");
    });

    it('keeps Ruffle out of the app document', () => {
        expect(preview).not.toMatch(/RufflePlayer|ruffle\.js/);
        expect(preview).toContain('sandbox="allow-scripts"');
        expect(preview).not.toContain('allow-same-origin');
        expect(preview).toContain('src="/swf-frame.html"');
    });

    it('takes a movie only from the page that framed it, and asks Ruffle not to reach out', () => {
        expect(frameScript).toContain('event.source !== window.parent || event.origin !== window.location.origin');
        expect(frameScript).toContain("allowNetworking: 'none'");
        expect(frameScript).toContain("openUrlMode: 'deny'");
        expect(frameScript).toContain('allowScriptAccess: false');
        // The config has to be on the global before ruffle.js runs.
        expect(page.indexOf('/swf-frame.js')).toBeLessThan(page.indexOf('/libs/ruffle/ruffle.js'));
    });
});
