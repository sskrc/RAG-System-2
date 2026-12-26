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
        block('FRONTEND_FILE_SERVER="file_server {', '        }"'),
        block("FRONTEND_ASSET_CACHE='", '        header @hashed Cache-Control "public, max-age=31536000, immutable"\''),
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
            '/simulation-host.html',
            '/simulation-frame.html',
            '/swf-frame.html',
            '/assets/stepImport.worker-*',
            '/assets/rhino3dm.worker-*',
            '/assets/typstRender.worker-*',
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
            expect(body.slice(-3), path).toEqual(['file_server {', 'precompressed br gzip', '}']);
            expect(body.some((l) => /^(try_files|rewrite|uri)\b/.test(l)), path).toBe(false);
        }
    });

    it('send the frames and the worker their own policies', () => {
        const header = (path: string) =>
            ownPolicyHandles().find((h) => h.path === path)?.body.find((l) => l.startsWith('header Content-Security-Policy '));
        expect(header('/preview-frame.html')).toBe(`header Content-Security-Policy "${policyOf('PREVIEW_FRAME_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/simulation-host.html')).toBe(`header Content-Security-Policy "${policyOf('SIMULATION_HOST_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/simulation-frame.html')).toBe(`header Content-Security-Policy "${policyOf('SIMULATION_FRAME_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/swf-frame.html')).toBe(`header Content-Security-Policy "${policyOf('SWF_FRAME_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/assets/stepImport.worker-*')).toBe(`header Content-Security-Policy "${policyOf('STEP_WORKER_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/assets/rhino3dm.worker-*')).toBe(`header Content-Security-Policy "${policyOf('STEP_WORKER_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/assets/typstRender.worker-*')).toBe(`header Content-Security-Policy "${policyOf('STEP_WORKER_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/netron/*')).toBe(`header Content-Security-Policy "${policyOf('NETRON_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/libs/webvensim/*')).toBe(`header Content-Security-Policy "${policyOf('WEBVENSIM_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/libs/webvensim/assets/sim-worker-*')).toBe(`header Content-Security-Policy "${policyOf('WEBVENSIM_WORKER_CONTENT_SECURITY_POLICY')}"`);
        expect(header('/emulatorjs/*')).toBeUndefined();
    });

    it('send no page the cross-origin isolation headers', () => {
        // Anywhere in the Caddyfile they would break the frames of Collabora, Scratch and WebVensim.
        expect(setup).not.toMatch(/Cross-Origin-Embedder-Policy|Document-Isolation-Policy/);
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
        const handle = app.slice(app.indexOf('\n    handle {')).split('\n    }')[0];
        const body = handle.split('\n').map((l) => l.trim());
        expect(body).toContain('header Content-Security-Policy "${SPA_CONTENT_SECURITY_POLICY}"');
        expect(body).toContain('try_files {path} /index.html');
        // No header in the app's handle is chosen by a matcher.
        expect(body.filter((l) => l.startsWith('header '))).toEqual(['header Content-Security-Policy "${SPA_CONTENT_SECURITY_POLICY}"', 'header Cache-Control no-cache']);
        expect(setup).not.toContain('@app_page');
    });

    // Issue #45. What Caddy answers with these was read with curl (frontend-static-cache-2026-12-26.md).
    it('let a browser keep only the files named by their content, and never the page', () => {
        for (const { path, body } of ownPolicyHandles()) {
            const cache = body.filter((l) => l.includes('Cache-Control'));
            expect(cache, path).toEqual(path.startsWith('/assets/')
                ? ['header Cache-Control no-store', 'header @unhashed Cache-Control no-cache', 'header @hashed Cache-Control "public, max-age=31536000, immutable"']
                : ['header Cache-Control no-cache']);
        }
        const hashed = new RegExp(/@hashed path_regexp (\S+)/.exec(setup)?.[1] ?? 'no pattern');
        expect(setup).toContain(`@unhashed not path_regexp ${hashed.source.replaceAll('\\/', '/')}`);
        for (const name of ['/assets/index-B1tHPUMh.js', '/assets/AniPreview--oVVv0UD.js', '/assets/inter-latin-wght-normal-Dx4kXJAl.woff2']) expect(name).toMatch(hashed);
        for (const name of ['/assets/workers/rle.worker.min.js', '/assets/workers/labeling.worker.min.js.map', '/assets/index.js', '/index.html']) expect(name).not.toMatch(hashed);
        // The one plugin that names a file of /assets/ itself puts it in workers/, which the pattern leaves out.
        expect([...viteConfig.matchAll(/fileName: `?'?assets\/([^/]*)/g)].map((m) => m[1])).toEqual(['workers']);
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
