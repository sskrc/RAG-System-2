import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The STEP, 3DM and Typst viewers run their kernels in a worker whose script
// Caddy serves with a policy that allows eval (stepImport.worker.ts,
// cad3d/rhino3dm.worker.ts, typst/typstRender.worker.ts; the three share the
// STEP policy). The rule matches the file name Vite gives the worker chunk,
// `<name>.worker-<hash>.js`, which comes from the source's name: renaming a
// worker without the rule would put it back under the page's policy, and
// every file of that format would fail to open.

const setup = readFileSync(fileURLToPath(new URL('../../../../../../../../setup/container/80-caddy.sh', import.meta.url)), 'utf8');
const policies = readFileSync(fileURLToPath(new URL('../../../../../../../../deploy/content-security-policies.env', import.meta.url)), 'utf8');
const policyOf = (name: string) => {
    const line = policies.split('\n').find((l) => l.startsWith(`${name}=`));
    if (!line) throw new Error(`deploy/content-security-policies.env does not define ${name}`);
    return line.slice(name.length + 1).replace(/^"|"$/g, '');
};
const scriptSrc = (policy: string) =>
    policy.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src '))!.split(/\s+/).slice(1);

/** The worker's source, the file that starts it, and the chunk name Caddy's handle matches. */
const WORKERS = [
    { format: 'STEP', worker: '../stepImport.worker.ts', starter: '../stepImport.ts', import: './stepImport.worker?worker', chunk: 'stepImport.worker-*' },
    { format: '3DM', worker: '../cad3d/rhino3dm.worker.ts', starter: '../cad3d/rhino3dm.ts', import: './rhino3dm.worker?worker', chunk: 'rhino3dm.worker-*' },
    { format: 'Typst', worker: '../typst/typstRender.worker.ts', starter: '../typst/typstClient.ts', import: './typstRender.worker?worker', chunk: 'typstRender.worker-*' },
] as const;

describe.each(WORKERS)('the $format worker policy', ({ worker, starter, import: importLine, chunk }) => {
    it('is served for the worker the viewer starts', () => {
        expect(existsSync(fileURLToPath(new URL(worker, import.meta.url)))).toBe(true);
        const source = readFileSync(fileURLToPath(new URL(starter, import.meta.url)), 'utf8');
        expect(source).toContain(`from '${importLine}'`);
        // A handle of its own (FRONTEND_OWN_POLICY_FILES), out of the page
        // policy (caddyFrontendPolicy.test.ts checks the handles).
        expect(setup).toContain(`  "/assets/${chunk} STEP_WORKER_CONTENT_SECURITY_POLICY"`);
    });
});

describe('the policy the workers share', () => {
    it('adds eval and nothing else to what the page allows', () => {
        const page = scriptSrc(policyOf('SPA_CONTENT_SECURITY_POLICY'));
        const worker = scriptSrc(policyOf('STEP_WORKER_CONTENT_SECURITY_POLICY'));
        expect(worker.filter((source) => !page.includes(source))).toEqual(["'unsafe-eval'"]);
    });
});
