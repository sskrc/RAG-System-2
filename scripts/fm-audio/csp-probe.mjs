#!/usr/bin/env node
// Opens the fm-audio bundle's probe engine under the production policy and
// measures what the viewer will depend on: a module Worker that holds a WASM,
// and an AudioWorklet that plays what the Worker renders, all from the app's
// own origin, with the Content-Security-Policy of deploy/content-security-policies.env.
//
//   node scripts/fm-audio/csp-probe.mjs [--keep-out DIR]
//
// The server is Caddy (the version the installer uses is not pinned by digest here: the image
// below is), in a throwaway `docker run --rm` bound to 127.0.0.1, set up like the app's
// handle of setup/container/80-caddy.sh: the policy on whatever is served, nosniff, the
// security headers. A second path (/strict/) serves the same files under a policy without
// 'wasm-unsafe-eval', to show that the policy of the worker's own response is what decides.
// Chrome (headless, over the DevTools protocol) opens it as `localhost` (a secure context) and as
// a name that is not (fm.test, mapped to 127.0.0.1; what dev is). Exit status 1 when a
// measurement is not what the viewer needs. The Caddy runs on the host's network (bound to 127.0.0.1 only):
// the probe has to reach it as `localhost`, and a published port would need the host's firewall. docs/fm-audio.md.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from '../../apps/frontend-web/e2e/lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const bundle = join(root, 'apps/frontend-web/public/libs/fm-audio');
const CADDY = 'caddy@sha256:226d1f059b75399fe19182893c7184591c07b97afc8dfcf44eeb80c9a77a530f'; // 2.8
const NAME = 'fm-audio-csp-probe';
const PORT = Number(process.env.FM_AUDIO_PROBE_PORT || 38417);
const docker = process.env.FM_AUDIO_DOCKER || 'docker';

const env = readFileSync(join(root, 'deploy/content-security-policies.env'), 'utf8');
const policy = env.match(/^SPA_CONTENT_SECURITY_POLICY="([^"]+)"$/m)?.[1];
if (!policy) throw new Error('SPA_CONTENT_SECURITY_POLICY がありません');
const strictPolicy = policy.replace(" 'wasm-unsafe-eval'", '');
if (strictPolicy === policy) throw new Error("SPA の方針に 'wasm-unsafe-eval' がなく、対照が作れません");

const stage = mkdtempSync(join(tmpdir(), 'fm-audio-probe.'));
const out = mkdtempSync(join(tmpdir(), 'fm-audio-probe-chrome.'));
const cleanup = () => {
  spawnSync(docker, ['rm', '-f', NAME], { stdio: 'ignore' });
  rmSync(stage, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
};
process.on('exit', cleanup);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));

// What the server serves: the bundle as it is, and the page of the probe.
mkdirSync(join(stage, 'libs'), { recursive: true });
cpSync(bundle, join(stage, 'libs/fm-audio'), { recursive: true });
cpSync(join(here, 'csp-probe/eval-worker.js'), join(stage, 'libs/fm-audio/probe-eval-worker.js'));
mkdirSync(join(stage, 'probe'));
cpSync(join(here, 'csp-probe/probe.html'), join(stage, 'probe/probe.html'));
cpSync(join(here, 'csp-probe/probe-main.js'), join(stage, 'probe/probe-main.js'));
writeFileSync(join(stage, 'index.html'), '<!doctype html><title>app</title>\n');
// An answer that is neither of the probe's: whatever is not a file is index.html (try_files),
// under the app's policy.
writeFileSync(join(stage, 'Caddyfile'), `{
\tauto_https off
\tadmin off
}

http://localhost:${PORT}, http://127.0.0.1:${PORT}, http://fm.test:${PORT} {
\tbind 127.0.0.1
\tencode gzip zstd
\theader {
\t\tX-Content-Type-Options nosniff
\t\tReferrer-Policy strict-origin-when-cross-origin
\t\tPermissions-Policy "camera=(self), microphone=(self), geolocation=()"
\t\tdefer
\t}
\thandle /strict/* {
\t\turi strip_prefix /strict
\t\troot * /srv/site
\t\theader Content-Security-Policy "${strictPolicy}"
\t\tfile_server
\t}
\thandle {
\t\troot * /srv/site
\t\theader Content-Security-Policy "${policy}"
\t\ttry_files {path} /index.html
\t\tfile_server
\t}
}
`);

const run = (args, options = {}) => spawnSync(docker, args, { encoding: 'utf8', ...options });
if (run(['image', 'inspect', CADDY]).status !== 0) {
  const pull = run(['pull', CADDY], { stdio: 'inherit' });
  if (pull.status !== 0) throw new Error('Caddy のイメージを取れません');
}
run(['rm', '-f', NAME]);
const started = run(['run', '-d', '--rm', '--name', NAME, '--network', 'host', '--read-only', '--cap-drop', 'ALL',
  '--cap-add', 'NET_BIND_SERVICE', // the caddy binary carries that file capability: with none in the set it will not exec
  '--security-opt', 'no-new-privileges', '--memory', '256m', '--tmpfs', '/data:uid=' + process.getuid(), '--tmpfs', '/config:uid=' + process.getuid(),
  '--user', `${process.getuid()}:${process.getgid()}`, // the stage is ours alone (0700)
 
  '-v', `${stage}:/srv/site:ro`, '-v', `${join(stage, 'Caddyfile')}:/etc/caddy/Caddyfile:ro`, CADDY]);
if (started.status !== 0) throw new Error(`Caddy が起動しません: ${started.stderr}`);
let lastStatus = '';
for (let i = 0; ; i++) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/probe/probe.html`); if (r.ok) break; lastStatus = r.status; } catch (error) { lastStatus = String(error); }
  if (i > 50) throw new Error(`Caddy が ${PORT} で答えません (${lastStatus}): ${run(['logs', NAME]).stderr.split('\n').slice(-3).join(' ')}`);
  await sleep(200);
}

const cdp = await launch({ dir: out, extraArgs: ['--host-resolver-rules=MAP fm.test 127.0.0.1', '--mute-audio'] });
const evaluate = async (expression) => (await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
async function open(url) {
  const from = cdp.logs.length;
  await cdp.send('Page.navigate', { url });
  const started = Date.now();
  while (Date.now() - started < 40000) {
    if (await evaluate('window.__probe ? 1 : 0').catch(() => 0)) break;
    await sleep(200);
  }
  const result = await evaluate('window.__probe || null');
  return { result, logs: cdp.logs.slice(from).map((l) => l.text).filter((t) => /Content Security Policy|Refused|violat|exception|error/i.test(t)) };
}

const rows = [];
const check = (name, ok, detail = '') => { rows.push({ name, ok: Boolean(ok), detail }); };
const base = `http://localhost:${PORT}`;

// 1. localhost: a secure context under the app's policy.
const secure = await open(`${base}/probe/probe.html`);
const s = secure.result?.steps ?? {};
check('localhost は secure context', secure.result?.isSecureContext === true && secure.result?.audioWorkletNode === true);
check('/libs/fm-audio/ の応答にアプリの CSP が付く', ['worker', 'glue', 'wasm', 'worklet'].every((k) => s.responses?.value?.[k]?.csp === policy), JSON.stringify(s.responses?.value?.worker));
check('応答の型 (.mjs/.js は JavaScript・.wasm は application/wasm)', /javascript/.test(s.responses?.value?.glue?.type ?? '') && /javascript/.test(s.responses?.value?.worker?.type ?? '') && s.responses?.value?.wasm?.type === 'application/wasm', JSON.stringify(Object.fromEntries(Object.entries(s.responses?.value ?? {}).map(([k, v]) => [k, v.type]))));
check('ページで new Function は止まる (CSP が効いている)', /^blocked/.test(s.mainThreadNewFunction?.value ?? ''));
check('ページで WASM をコンパイルできる (wasm-unsafe-eval だけで足りる)', s.mainThreadWasm?.ok, s.mainThreadWasm?.error);
check('Worker でも new Function・eval は止まり、WASM はコンパイルできる', /^blocked/.test(s.evalWorker?.value?.newFunction ?? '') && /^blocked/.test(s.evalWorker?.value?.eval ?? '') && s.evalWorker?.value?.wasmCompile === 'allowed', JSON.stringify(s.evalWorker));
check('module Worker が WASM (Emscripten の ES モジュール) を読んで PCM を作る', s.engineAndSound?.ok && s.engineAndSound.value.state?.peak > 0.05, JSON.stringify(s.engineAndSound?.value?.state ?? s.engineAndSound));
check('AudioWorklet のモジュールが読め、Worker の PCM を鳴らす (無音でない)', s.engineAndSound?.ok && s.engineAndSound.value.stat?.played >= 24000 && s.engineAndSound.value.stat?.peak > 0.05, JSON.stringify(s.engineAndSound?.value?.stat ?? s.engineAndSound));
check('SharedArrayBuffer は要らない (cross-origin isolated でなくて動く)', secure.result?.crossOriginIsolated === false && s.engineAndSound?.ok, `crossOriginIsolated=${secure.result?.crossOriginIsolated}`);

// 2. a name that is not a secure context: what dev is.
const insecure = await open(`http://fm.test:${PORT}/probe/probe.html`);
const i = insecure.result?.steps ?? {};
check('fm.test (平文 HTTP の別名) は secure context でなく AudioWorklet が無い', insecure.result?.isSecureContext === false && insecure.result?.audioWorkletNode === false);
check('非 secure context でも AudioWorkletNode は定義されている (audioWorklet in AudioContext.prototype は偽): 再生の可否は isSecureContext で決める', insecure.result?.audioWorkletNodeDefined === true && insecure.result?.audioWorkletInPrototype === false && secure.result?.audioWorkletNodeDefined === true && secure.result?.audioWorkletInPrototype === true, JSON.stringify({ insecure: [insecure.result?.audioWorkletNodeDefined, insecure.result?.audioWorkletInPrototype], secure: [secure.result?.audioWorkletNodeDefined, secure.result?.audioWorkletInPrototype] }));
check('それでも Worker と WASM は動き、状態 (PCM のピーク) は出る (dev の表示)', i.engineAndSound?.ok && i.engineAndSound.value.state?.peak > 0.05, JSON.stringify(i.engineAndSound?.value?.state ?? i.engineAndSound));

// 3. the control: the worker's own response decides.
const strict = await open(`${base}/probe/probe.html?base=/strict/libs/fm-audio/`);
const t = strict.result?.steps ?? {};
check("対照: Worker の応答の CSP に 'wasm-unsafe-eval' が無ければ、Worker の WASM は止まる", t.evalWorker?.value?.wasmCompile?.startsWith('blocked') && t.engineAndSound?.ok === false, JSON.stringify({ worker: t.evalWorker?.value, engine: t.engineAndSound?.error }));

cdp.close();
let failed = 0;
for (const row of rows) {
  console.log(`${row.ok ? 'OK' : 'NG'} ${row.name}${row.ok ? '' : `  ${row.detail}`}`);
  if (!row.ok) failed++;
}
console.log(JSON.stringify({ policy, strictPolicy, secure: secure.result, insecure: insecure.result, strict: strict.result, violations: { secure: secure.logs, insecure: insecure.logs, strict: strict.logs } }, null, 1));
process.exit(failed ? 1 : 0);
