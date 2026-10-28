import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WEBVENSIM_EMBED_URL, WEBVENSIM_PROTOCOL } from '../vensim/webvensimEmbed';

// WebVensim's editor comes from WebVensim's releases (web-assets.manifest.json,
// `scripts/assets-dist.py pin`), and Caddy serves it under policies of its own
// (deploy/content-security-policies.env): the page may not eval nor connect
// anywhere, its simulation worker may eval. The worker's rule matches the file
// name WebVensim gives it, `assets/sim-worker-<hash>.js`; a release that renamed
// it would put it under the page's policy and every model would fail to run.
// webvensim-integration-2026-10-28.md.

const repo = (relative: string) => fileURLToPath(new URL(`../../../../../../../../${relative}`, import.meta.url));
const read = (relative: string) => readFileSync(repo(relative), 'utf8');
const setup = read('setup/container/80-caddy.sh');
const policies = read('deploy/content-security-policies.env');
const manifest = JSON.parse(read('web-assets.manifest.json')) as { bundles: { name: string; dir: string; repo?: string; release_tag?: string }[] };

const policyOf = (name: string) => {
    const line = policies.split('\n').find((l) => l.startsWith(`${name}=`));
    if (!line) throw new Error(`deploy/content-security-policies.env does not define ${name}`);
    return line.slice(name.length + 1).replace(/^"|"$/g, '');
};
const directive = (policy: string, name: string) =>
    policy.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `))?.split(/\s+/).slice(1);

const bundle = manifest.bundles.find((b) => b.name === 'webvensim-embed.tar.gz');
const unpacked = bundle ? repo(bundle.dir) : '';

describe('WebVensim\'s editor', () => {
    it('is a bundle of WebVensim\'s own release, unpacked where the viewer frames it', () => {
        expect(bundle).toMatchObject({ repo: 'sskrc/WebVensim', dir: 'apps/frontend-web/public/libs/webvensim' });
        expect(WEBVENSIM_EMBED_URL).toBe(`/${bundle!.dir.replace('apps/frontend-web/public/', '')}/embed.html`);
    });

    it('runs without network, and eval only in its simulation worker', () => {
        const page = policyOf('WEBVENSIM_CONTENT_SECURITY_POLICY');
        const worker = policyOf('WEBVENSIM_WORKER_CONTENT_SECURITY_POLICY');
        expect(directive(page, 'connect-src')).toEqual(["'none'"]);
        expect(directive(worker, 'connect-src')).toEqual(["'none'"]);
        expect(directive(page, 'script-src')).toEqual(["'self'"]);
        expect(directive(worker, 'script-src')!.filter((s) => !directive(page, 'script-src')!.includes(s))).toEqual(["'unsafe-eval'"]);
        expect(setup).toContain('  "/libs/webvensim/assets/sim-worker-* WEBVENSIM_WORKER_CONTENT_SECURITY_POLICY"');
        expect(setup).toContain('  "/libs/webvensim/* WEBVENSIM_CONTENT_SECURITY_POLICY"');
    });

    // The unpacked bundle is not in git (CI does not fetch it): checked where it is.
    it.skipIf(!existsSync(`${unpacked}/webvensim-embed.json`))('speaks the protocol this app speaks, with its worker where the rule expects it', () => {
        const info = JSON.parse(readFileSync(`${unpacked}/webvensim-embed.json`, 'utf8')) as { protocol: string; version: string };
        expect(info.protocol).toBe(WEBVENSIM_PROTOCOL);
        expect(info.version).toBe(bundle!.release_tag);
        expect(readdirSync(`${unpacked}/assets`).some((f) => /^sim-worker-[^/]+\.js$/.test(f))).toBe(true);
        expect(readFileSync(`${unpacked}/embed.html`, 'utf8')).not.toMatch(/<script>(?!<\/script>)/);
    });
});
