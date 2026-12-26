// node e2e/words.mjs [label]
// The catalogs come in parts (src/i18n.ts, Issue #44). For each page, in Japanese and in English: what the browser reads
// before the page is drawn (JavaScript and CSS, as sent over the wire), and that no key shows in place of its words; then
// a file and the editor opened, the language changed, and what is shown when a catalog cannot be read.
// APP is the app's URL. With e2e/serve.mjs the sizes are the files' own; behind Caddy, the compressed ones
// (SHARE=1 adds a share link's page, which Caddy leaves to the backend: with e2e/serve.mjs only).
import { launch, mockApi, makeInodes, evaluate, waitFor, sleep, openRow, byText, text, join, mkdirSync } from './lib.mjs';
import { chatRoutes } from './scenarios/chat.mjs';

const HERE = new URL('.', import.meta.url).pathname;
const [, , label = 'words'] = process.argv;
const OUT = join(HERE, 'out', label);
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || 'http://127.0.0.1:28899';
const RAW_KEY = /(?:^|[\s(])[a-z][A-Za-z]+(?:\.[A-Za-z0-9_]+){1,}(?=$|[\s).,:])/gm;
const FILES = makeInodes([
  { name: 'table.csv', body: 'a,b\n1,2\n' },
  { name: 'notes.txt', body: 'hello\n' },
]);
const NAMES = new Set(FILES.map((file) => file.name));
const rawKeys = (page) => [...page.matchAll(RAW_KEY)].map((m) => m[0].trim()).filter((word) => !NAMES.has(word) && !/^\w+\.(?:com|org|net|md|txt)$/.test(word));

let failed = 0;
const say = (name, ok, more = '') => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${more}`); };

const open = async ({ path, language, blocked = [] }) => {
  const cdp = await launch({ dir: OUT });
  const read = new Map();
  const sizes = { script: 0, style: 0, files: 0 };
  cdp.on((m) => {
    if (m.method === 'Network.responseReceived' && ['Script', 'Stylesheet'].includes(m.params.type)) read.set(m.params.requestId, m.params.type);
    if (m.method === 'Network.loadingFinished' && read.has(m.params.requestId)) {
      sizes[read.get(m.params.requestId) === 'Script' ? 'script' : 'style'] += m.params.encodedDataLength;
      sizes.files += 1;
    }
  });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { if (!localStorage.getItem('rag-ui-language')) localStorage.setItem('rag-ui-language', '${language}'); } catch (e) {}` });
  if (blocked.length) await cdp.send('Network.setBlockedURLs', { urls: blocked });
  await mockApi(cdp, { inodesByParent: { 1: FILES }, shell: { ai_processing_enabled: true, photo_explorer_enabled: true }, ...(path === '/chat' ? { routes: chatRoutes({}) } : {}) });
  await cdp.send('Page.navigate', { url: `${APP}${path}` });
  await waitFor(cdp, `document.getElementById('root')?.innerText.trim().length > 20 && !/^Loading/.test(document.getElementById('root').innerText.trim())`, 30000);
  return { cdp, sizes };
};

for (const [name, path] of [['files', '/'], ['photos', '/photos'], ['chat', '/chat'], ...(process.env.SHARE === '1' ? [['share', '/share/none']] : []), ['file-view', '/file-view?bytes=/none&name=a.csv&size=1']]) {
  for (const language of ['ja', 'en']) {
    const { cdp, sizes } = await open({ path, language });
    await sleep(600);
    const page = await text(cdp);
    const lang = await evaluate(cdp, 'document.documentElement.lang');
    say(`${name} ${language}`, rawKeys(page).length === 0 && lang === language && page.length > 0, `JS ${Math.round(sizes.script / 1024)} KB, CSS ${Math.round(sizes.style / 1024)} KB, ${sizes.files} files ${rawKeys(page).join(' ')}`);
    cdp.close();
  }
}

for (const language of ['ja', 'en']) {
  for (const file of ['table.csv', 'notes.txt']) {
    const { cdp } = await open({ path: '/', language });
    await waitFor(cdp, `!!(${byText(file)})`);
    await sleep(800);
    await openRow(cdp, file);
    const drawn = await waitFor(cdp, `!!document.querySelector('.full-preview-card [data-preview-body]:not([data-preview-body="loading"])')`, 30000);
    await sleep(1500);
    const page = await text(cdp);
    const labels = await evaluate(cdp, `[...document.querySelectorAll('[aria-label],[title],[placeholder]')].map((e) => [e.getAttribute('aria-label'), e.getAttribute('title'), e.getAttribute('placeholder')].filter(Boolean).join('\\n')).join('\\n')`);
    const raw = [...rawKeys(page), ...rawKeys(labels)];
    say(`open ${file} ${language}`, drawn && raw.length === 0, raw.join(' '));
    cdp.close();
  }
}

if (process.env.OLD !== '1') {
  {
    const { cdp } = await open({ path: '/settings', language: 'ja' });
    const button = (n) => `document.querySelectorAll('.settings-lang-button')[${n}]`;
    await waitFor(cdp, button(1));
    await cdp.send('Network.setBlockedURLs', { urls: ['*/assets/translation-*'] });
    await evaluate(cdp, `${button(1)}.click()`);
    const told = await waitFor(cdp, `document.body.innerText.includes('その言語の文言を読み込めませんでした')`, 5000);
    say('a language whose words do not come', told && await evaluate(cdp, 'document.documentElement.lang') === 'ja');
    await cdp.send('Network.setBlockedURLs', { urls: [] });
    await evaluate(cdp, `${button(1)}.click()`);
    const changed = await waitFor(cdp, `document.documentElement.lang === 'en'`, 5000);
    await sleep(300);
    const page = await text(cdp);
    say('the language changed in the settings', changed && rawKeys(page).length === 0 && /Language/.test(page), rawKeys(page).join(' '));
    cdp.close();
  }
  {
    const { cdp } = await open({ path: '/', language: 'ja', blocked: ['*/assets/translation-*'] });
    const page = await text(cdp);
    say('no words at all', /読み込めませんでした/.test(page) && /could not be loaded/.test(page) && rawKeys(page).length === 0, page.slice(0, 120));
    cdp.close();
  }
  {
    const { cdp } = await open({ path: '/', language: 'ja', blocked: ['*/assets/viewers-*'] });
    await waitFor(cdp, `!!(${byText('table.csv')})`);
    await sleep(800);
    await openRow(cdp, 'table.csv');
    await waitFor(cdp, `document.querySelector('[role="alert"]')`, 15000);
    const page = await text(cdp);
    say('no words for a viewer', rawKeys(page).length === 0 && /再読み込み|再試行/.test(page), page.slice(-160));
    cdp.close();
  }
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
