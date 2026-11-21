import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// How Caddy serves the frontend (write_caddyfile in setup/container/80-caddy.sh), SC-23. The
// app's handle rewrites a missing path to /index.html, and a header with a
// path matcher there was judged by the path before the rewrite: a missing file
// under a directory that is out of the app's policy came back as the whole app
// without it. Now the files out of the app's policy are handles of their own
// with no fallback, and the app's handle puts the policy on everything.

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const setup = read('../../../../setup/container/80-caddy.sh');
// The one copy of the policies, which the setup sources (AR-28).
const policies = read('../../../../deploy/content-security-policies.env');
const viteConfig = read('../../vite.config.ts');

const POLICIES = [
    'SPA_CONTENT_SECURITY_POLICY',
    'PREVIEW_FRAME_CONTENT_SECURITY_POLICY',
    'SIMULATION_HOST_CONTENT_SECURITY_POLICY',
    'SIMULATION_FRAME_CONTENT_SECURITY_POLICY',
    'STEP_WORKER_CONTENT_SECURITY_POLICY',
    'SWF_FRAME_CONTENT_SECURITY_POLICY',
    'NETRON_CONTENT_SECURITY_POLICY',
    'WEBVENSIM_CONTENT_SECURITY_POLICY',
    'WEBVENSIM_WORKER_CONTENT_SECURITY_POLICY',
    'BROWSER_PAGE_CONTENT_SECURITY_POLICY',
] as const;

const lines = setup.split('\n');
const policyLine = (name: string) => {
    const line = policies.split('\n').find((l) => l.startsWith(`${name}=`));
    if (!line) throw new Error(`deploy/content-security-policies.env does not define ${name}`);
    return line;
};
const policyOf = (name: string) => policyLine(name).slice(name.length + 1).replace(/^"|"$/g, '');
const block = (start: string, end: string) => {
    const from = lines.findIndex((l) => l.startsWith(start));
    if (from < 0) throw new Error(`setup/container/80-caddy.sh has no ${start}`);
    const to = lines.findIndex((l, i) => i > from && l === end);
    return lines.slice(from, to + 1).join('\n');
};

/** Runs the setup's own function and returns the handles it writes. */
const ownPolicyHandles = () => {
    const script = [
        ...POLICIES.map(policyLine),
        block('FRONTEND_OWN_POLICY_FILES=(', ')'),
        block('frontend_own_policy_handles() {', '}'),
        'FRONTEND_STATE_DIR=/srv/frontend',
        'frontend_own_policy_handles',
    ].join('\n');
    const out = execFileSync('bash', ['-c', script], { encoding: 'utf8' });
    return [...out.matchAll(/^ {4}handle (\S+) \{\n([\s\S]*?)\n {4}\}$/gm)].map((m) => ({
        path: m[1],
        body: m[2].split('\n').map((l) => l.trim()),
    }));
};

describe('the frontend handles in the Caddyfile', () => {
    it('serve each file out of the app policy on its own, with no fallback to the app', () => {
        const handles = ownPolicyHandles();
        expect(handles.map((h) => h.path)).toEqual([
            '/preview-frame.html',
            '/browser.html',
            '/simulation-host.html',
            '/simulation-frame.html',
            '/swf-frame.html',
            '/assets/stepImport.worker-*',
            '/v86.html',
            '/lib/v86/*',
            '/emulator.html',
            '/emulatorjs/*',
            '/libs/scratch/*',
            '/libs/webvensim/assets/sim-worker-*',
            '/libs/webvensim/*',
            '/netron/*',
        ]);
        for (const { path, body } of handles) {
            expect(body[0], path).toBe('root * /srv/frontend/current');
            expect(body.at(-1), path).toBe('file_server');
            expect(body.some((l) => /^(try_files|rewrite|uri)\b/.test(l)), path).toBe(false);
        }
    });

    it('send the frames and the worker their own policies', () => {
        const header = (path: string) =>
            ownPolicyHandles().find((h) => h.path === path)?.body.find((l) => l.startsWith('header '));
        expect(header('/preview-frame.html')).toBe(`header Content-Security-Policy "${policyOf('PREVIEW_FRAME_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/simulation-host.html')).toBe(`header Content-Security-Policy "${policyOf('SIMULATION_HOST_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/simulation-frame.html')).toBe(`header Content-Security-Policy "${policyOf('SIMULATION_FRAME_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/swf-frame.html')).toBe(`header Content-Security-Policy "${policyOf('SWF_FRAME_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/assets/stepImport.worker-*')).toBe(`header Content-Security-Policy "${policyOf('STEP_WORKER_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/netron/*')).toBe(`header Content-Security-Policy "${policyOf('NETRON_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/libs/webvensim/*')).toBe(`header Content-Security-Policy "${policyOf('WEBVENSIM_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/libs/webvensim/assets/sim-worker-*')).toBe(`header Content-Security-Policy "${policyOf('WEBVENSIM_WORKER_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/browser.html')).toBe(`header Content-Security-Policy "${policyOf('BROWSER_PAGE_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/emulatorjs/*')).toBeUndefined();
    });

    it('send the cross-origin isolation headers on the chat browser page and on no other handle', () => {
        const isolating = ownPolicyHandles().filter((h) => h.body.includes('header Cross-Origin-Embedder-Policy "require-corp"'));
        expect(isolating.map((h) => h.path)).toEqual(['/browser.html']);
        expect(isolating[0].body).toContain('header Cross-Origin-Opener-Policy "same-origin"');
        expect(isolating[0].body).toContain('header Document-Isolation-Policy "isolate-and-require-corp"');
        expect(ownPolicyHandles().filter((h) => h.body.some((l) => l.includes('Cross-Origin-Opener-Policy'))).map((h) => h.path)).toEqual(['/browser.html']);
        // Nowhere else in the Caddyfile: the app's own handle would break the frames of Collabora, Scratch and WebVensim.
        expect(setup.match(/Cross-Origin-Embedder-Policy "require-corp"/g)).toHaveLength(1);
    });

    it('keep the page that runs what a model wrote from prefetching names and sending a Referer', () => {
        const body = (path: string) => ownPolicyHandles().find((h) => h.path === path)?.body ?? [];
        for (const path of ['/simulation-host.html', '/simulation-frame.html']) {
            expect(body(path)).toContain('header X-DNS-Prefetch-Control "off"');
            expect(body(path)).toContain('header Referrer-Policy "no-referrer"');
        }
        expect(body('/preview-frame.html')).not.toContain('header Referrer-Policy "no-referrer"');
    });

    it('put the app policy on everything the app handle serves, after the rewrite as before it', () => {
        const writer = block('write_caddyfile() {', '}');
        const app = writer.slice(writer.indexOf('$(frontend_own_policy_handles)'));
        const handle = app.slice(app.indexOf('    handle {'), app.indexOf('\n    }') + 6);
        const body = handle.split('\n').map((l) => l.trim());
        expect(body).toContain('header Content-Security-Policy "${SPA_CONTENT_SECURITY_POLICY}"');
        expect(body).toContain('try_files {path} /index.html');
        // No header in the app's handle is chosen by a matcher.
        expect(body.filter((l) => l.startsWith('header ')).length).toBe(1);
        expect(setup).not.toContain('@app_page');
    });

    it('match the meta the built index.html carries', () => {
        // Vite reads the app's policy from the same file.
        expect(viteConfig).toContain("deploy/content-security-policies.env");
        expect(viteConfig).toContain('^SPA_CONTENT_SECURITY_POLICY="([^"]*)"$');
        expect(setup).toContain('CONTENT_SECURITY_POLICIES="${RAG_TREE:-/opt/rag-system}/deploy/content-security-policies.env"');
        expect(setup).toContain('  source "$CONTENT_SECURITY_POLICIES" || return 1');
        expect(viteConfig).toContain("apply: 'build'");
        expect(viteConfig).toMatch(/plugins: \[[^\]]*spaPolicyMetaPlugin\(\)/);
    });
});
