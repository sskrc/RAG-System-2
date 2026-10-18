// node e2e/checks.mjs <label> [suite ...]
// Run the behaviour checks (checks/<suite>.mjs: explorer, chat, photos,
// preview) one suite after another against APP, and say which failed.
// Each suite writes out/<label>/<suite>.json; this exits 1 if any check failed.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const HERE = new URL('.', import.meta.url).pathname;
const [, , label = 'checks', ...only] = process.argv;
const suites = only.length ? only : readdirSync(`${HERE}checks`).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort();
const failed = [];
for (const suite of suites) {
  console.log(`# ${suite}`);
  const run = spawnSync(process.execPath, [`${HERE}checks/${suite}.mjs`, label], { stdio: 'inherit', env: process.env });
  if (run.status !== 0) failed.push(suite);
}
console.log(failed.length ? `FAILED: ${failed.join(', ')}` : `all ${suites.length} suites passed`);
process.exit(failed.length ? 1 : 0);
