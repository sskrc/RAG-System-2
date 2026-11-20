// @vitest-environment jsdom
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FmAbout from '../FmAbout';
import { parseNotices, type BundleDigests } from '../aboutNotices';
import type { AboutResult } from '../aboutLoader';
import en from '../../../../../../locales/en/translation.json';
import ja from '../../../../../../locales/ja/translation.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The words are the keys (and what they are given), so a test names what is said.
vi.mock('react-i18next', () => {
    const t = (key: string, values?: Record<string, unknown>) => (values ? `${key}|${JSON.stringify(values)}` : key);
    return { useTranslation: () => ({ t, i18n: { language: 'ja' } }) };
});

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const NOTICES = here('../../../../../../../../fm-audio/notices.json');
const SOURCE = here('../FmAbout.tsx');
const present = fs.existsSync(NOTICES);
const DIGESTS: BundleDigests = Object.fromEntries(['THIRD_PARTY_NOTICES.txt', 'licenses/BSD-2-Clause-98fmplayer.txt', 'licenses/CC0-1.0-rhythm-rom.txt', 'licenses/MIT-musl.txt', 'licenses/MIT-NCSA-emscripten.txt', 'licenses/Apache-2.0-WITH-LLVM-exception-libcxx.txt', 'licenses/Apache-2.0-WITH-LLVM-exception-libcxxabi.txt', 'licenses/Apache-2.0-WITH-LLVM-exception-compiler-rt.txt'].map((path, i) => [path, String(i).repeat(64)]));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

const modelOf = (json: unknown, language = 'ja'): AboutResult => {
    const model = parseNotices(json, 'pmd', DIGESTS, language);
    return model ? { kind: 'ready', model } : { kind: 'failed' };
};

const render = (load: (engineId: string, language: string) => Promise<AboutResult>) => {
    act(() => root.render(<FmAbout engineId="pmd" load={load} />));
};

const open = async () => {
    const details = host.querySelector('details') as HTMLDetailsElement;
    await act(async () => {
        details.open = true;
        details.dispatchEvent(new Event('toggle'));
    });
};

const settle = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
};

describe('FmAbout', () => {
    it('asks for nothing until the section is opened, and then for the engine\'s notices once', async () => {
        const load = vi.fn(async () => ({ kind: 'failed' }) as AboutResult);
        render(load);
        expect(host.querySelector('summary')?.textContent).toBe('preview.fmMusic.about.title');
        await settle();
        expect(load).not.toHaveBeenCalled();
        await open();
        await settle();
        expect(load).toHaveBeenCalledTimes(1);
        expect(load).toHaveBeenCalledWith('pmd', 'ja');
        // opened again: no second asking
        await open();
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('says it is loading while it waits, and that it could not be had when it could not, and nothing else breaks', async () => {
        let finish: (result: AboutResult) => void = () => undefined;
        render(() => new Promise<AboutResult>((resolve) => { finish = resolve; }));
        await open();
        expect(host.textContent).toContain('preview.fmMusic.about.loading');
        await act(async () => finish({ kind: 'failed' }));
        expect(host.textContent).toContain('preview.fmMusic.about.failed');
        expect(host.textContent).not.toContain('about.loading');
    });

    it('says it could not be had when the asking is refused', async () => {
        render(() => Promise.reject(new Error('boom')));
        await open();
        await settle();
        expect(host.textContent).toContain('preview.fmMusic.about.failed');
    });

    it('says it could not be had when the notices have no such engine', async () => {
        render(async () => modelOf({ engines: [] }));
        await open();
        await settle();
        expect(host.textContent).toContain('preview.fmMusic.about.failed');
    });

    it('does not set anything after it is unmounted', async () => {
        let finish: (result: AboutResult) => void = () => undefined;
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        render(() => new Promise<AboutResult>((resolve) => { finish = resolve; }));
        await open();
        act(() => root.unmount());
        await act(async () => finish({ kind: 'failed' }));
        expect(errors).not.toHaveBeenCalled();
        errors.mockRestore();
        root = createRoot(host);
    });

    it.skipIf(!present)('shows the engine, its licence and copyright, where it comes from, the change, the data and the offer of the source', async () => {
        render(async () => modelOf(JSON.parse(fs.readFileSync(NOTICES, 'utf8'))));
        await open();
        await settle();
        const text = host.textContent ?? '';
        for (const expected of ['PMD (98fmplayer のドライバと libopna・ymfm)', 'BSD-2-Clause', 'BSD-3-Clause', 'Copyright (c) 2021, Aaron Giles', 'https://github.com/aaronsgiles/ymfm', 'Copyright (c) 2016, Takamichi Horikawa', 'https://github.com/myon98/98fmplayer', '4fa914e4b2b994cb3ccf92d571a20a7cdf1fe36a', 'patches/98fmplayer-safety.patch', 'リズム音源の代替サンプル', 'rhythm/synth.py', '75bbaec5aff714a1239541e6b50a73325ea391c4e69350bd936334c154ec8bfc', '/libs/fm-audio-sources.tar.gz', 'fm-audio-sources.tar.gz', 'Emscripten 4.0.10']) {
            expect(text, expected).toContain(expected);
        }
        // the statement of where PMD comes from, in full, as it is in the file
        for (const expected of ['M. Kajihara (KAJA) 氏の PMD の再実装です', '2019-12-25', '正式なライセンス文ではなく', '40 件']) expect(text, expected).toContain(expected);
        // what the file says of the data's licence is what is shown, with no word of the screen's own
        expect(text).toContain('CC0-1.0');
    });

    it.skipIf(!present)('shows FMP\'s own lines of where it comes from with the FMP engine, and not the statement about PMD', async () => {
        const json = JSON.parse(fs.readFileSync(NOTICES, 'utf8'));
        const model = parseNotices(json, 'fmp', DIGESTS, 'ja');
        act(() => root.render(<FmAbout engineId="fmp" load={async () => (model ? { kind: 'ready', model } : { kind: 'failed' })} />));
        await open();
        await settle();
        const text = host.textContent ?? '';
        for (const expected of ['FMP (98fmplayer のドライバと libopna・ymfm)', 'Guu', '確認できませんでした', '許諾を主張するものではありません', 'patches/98fmplayer-fmp-safety.patch']) expect(text, expected).toContain(expected);
        expect(text).not.toContain('KAJA');
        expect(text).not.toContain('pmd_ssgeff.h');
    });

    it.skipIf(!present)('links to the upstream, the commit, the licence texts, the releases and the notice file, and to nothing else, and every link opens away from the page safely', async () => {
        render(async () => modelOf(JSON.parse(fs.readFileSync(NOTICES, 'utf8'))));
        await open();
        await settle();
        const all = [...host.querySelectorAll('a')];
        // the source bundle is the server's own file: a download of the same origin, not a link out
        const offer = all.filter((a) => a.getAttribute('href') === '/libs/fm-audio-sources.tar.gz');
        expect(offer).toHaveLength(1);
        expect(offer[0].hasAttribute('download')).toBe(true);
        expect(offer[0].hasAttribute('target')).toBe(false);
        const links = all.filter((a) => !offer.includes(a)).map((a) => ({ href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel') }));
        expect(links.length).toBeGreaterThanOrEqual(6);
        for (const link of links) {
            expect(link.href).toMatch(/^(https:\/\/|\/libs\/fm-audio\/[A-Za-z0-9_./-]+\?v=[0-9]{16}$)/);
            expect(link.target).toBe('_blank');
            expect(link.rel).toBe('noopener noreferrer');
        }
        const hrefs = [...links.map((link) => link.href), ...offer.map((a) => a.getAttribute('href'))];
        expect(hrefs).toContain('https://github.com/myon98/98fmplayer');
        expect(hrefs).toContain('https://github.com/myon98/98fmplayer/commit/4fa914e4b2b994cb3ccf92d571a20a7cdf1fe36a');
        expect(hrefs).toContain('/libs/fm-audio-sources.tar.gz');
        expect(hrefs).toContain(`/libs/fm-audio/THIRD_PARTY_NOTICES.txt?v=${'0'.repeat(16)}`);
        expect(hrefs.some((href) => href?.includes('BSD-2-Clause-98fmplayer.txt'))).toBe(true);
    });

    it('shows a hostile file as text and as nothing more: no element, no script, no javascript: link, no event handler, nothing long', async () => {
        const hostile = {
            engines: [{ id: 'pmd', title: '<img src=x onerror=alert(1)>', license_expression: '<script>alert(1)</script>', upstreams: ['u'] }],
            upstreams: {
                u: {
                    name: '<b>bold</b>',
                    license: '"><svg onload=alert(1)>',
                    copyright: '© <a href="javascript:alert(1)">x</a>',
                    repo: 'javascript:alert(1)',
                    commit: '<iframe src=//evil.test>',
                    patches: ['<style>*{display:none}</style>'],
                    provenance: { ja: ['<a href="javascript:alert(1)">click</a>', 'x'.repeat(100000)], en: [] },
                    license_text: 'javascript:alert(1)',
                },
            },
            samples: [{ id: 's', title: '<video src=x onerror=alert(1)>', license: 'L', used_by: ['pmd'], license_text: 'https://evil.test/a' }],
            runtime: { r: { name: '<object data=x>', license: 'javascript:alert(1)', license_text: '../../x' } },
            source_offer: { path: '<script>', asset: '"><img src=x>' },
            toolchain: { emscripten: '<i>1</i>' },
        };
        render(async () => modelOf(hostile));
        await open();
        await settle();
        const body = host.querySelector('details')!;
        // the only elements are the section's own
        const tags = new Set([...body.querySelectorAll('*')].map((node) => node.tagName.toLowerCase()));
        for (const tag of ['img', 'script', 'svg', 'iframe', 'style', 'video', 'object', 'b', 'i']) expect(tags.has(tag), tag).toBe(false);
        expect([...body.querySelectorAll('*')].some((node) => [...node.attributes].some((attribute) => attribute.name.startsWith('on')))).toBe(false);
        // the markup is there as the text it is
        expect(body.textContent).toContain('<img src=x onerror=alert(1)>');
        expect(body.textContent).toContain('<script>alert(1)</script>');
        // no link: the notice file's, which the page itself makes, is the only one allowed
        for (const a of body.querySelectorAll('a')) expect(a.getAttribute('href')).toMatch(/^\/libs\/fm-audio\/THIRD_PARTY_NOTICES\.txt\?v=\d{16}$/); // (a hostile offer makes no link)
        expect((body.textContent ?? '').length).toBeLessThan(5000);
    });

    it('shows what is there when most of the file is missing', async () => {
        render(async () => modelOf({ engines: [{ id: 'pmd' }] }));
        await open();
        await settle();
        expect(host.querySelector('a')?.getAttribute('href')).toBe(`/libs/fm-audio/THIRD_PARTY_NOTICES.txt?v=${'0'.repeat(16)}`);
        expect(host.textContent).toContain('preview.fmMusic.about.wrapper');
        expect(host.textContent).not.toContain('about.failed');
    });

    it('has no word of its own about a licence of the data: the licence shown is the file\'s', () => {
        const words = JSON.stringify({ en: (en.preview as unknown as { fmMusic: unknown }).fmMusic, ja: (ja.preview as unknown as { fmMusic: unknown }).fmMusic });
        expect(words).not.toMatch(/CC0/i);
        expect(fs.readFileSync(SOURCE, 'utf8')).not.toMatch(/CC0|dangerouslySetInnerHTML|innerHTML/);
    });
});
