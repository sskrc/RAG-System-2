import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The STEP viewer meshes in a worker whose script Caddy serves with a policy
// that allows eval (stepImport.worker.ts). The rule matches the file name Vite
// gives the worker chunk, `stepImport.worker-<hash>.js`, which comes from the
// source's name: renaming the worker without the rule would put it back under
// the page's policy, and every STEP file would fail to open.

const setup = readFileSync(fileURLToPath(new URL('../../../../../../../../setup/container/80-caddy.sh', import.meta.url)), 'utf8');
const policies = readFileSync(fileURLToPath(new URL('../../../../../../../../deploy/content-security-policies.env', import.meta.url)), 'utf8');
const policyOf = (name: string) => {
    const line = policies.split('\n').find((l) => l.startsWith(`${name}=`));
    if (!line) throw new Error(`deploy/content-security-policies.env does not define ${name}`);
    return line.slice(name.length + 1).replace(/^"|"$/g, '');
};
const scriptSrc = (policy: string) =>
    policy.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src '))!.split(/\s+/).slice(1);

describe('the STEP worker policy', () => {
    it('is served for the worker the viewer starts', () => {
        expect(existsSync(fileURLToPath(new URL('../stepImport.worker.ts', import.meta.url)))).toBe(true);
        const importer = readFileSync(fileURLToPath(new URL('../stepImport.ts', import.meta.url)), 'utf8');
        expect(importer).toContain("from './stepImport.worker?worker'");
        // A handle of its own (FRONTEND_OWN_POLICY_FILES), out of the page
        // policy (caddyFrontendPolicy.test.ts checks the handles).
        expect(setup).toContain('  "/assets/stepImport.worker-* STEP_WORKER_CONTENT_SECURITY_POLICY"');
    });

    it('adds eval and nothing else to what the page allows', () => {
        const page = scriptSrc(policyOf('SPA_CONTENT_SECURITY_POLICY'));
        const worker = scriptSrc(policyOf('STEP_WORKER_CONTENT_SECURITY_POLICY'));
        expect(worker.filter((source) => !page.includes(source))).toEqual(["'unsafe-eval'"]);
    });
});
