import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { bundleFileUrl, httpsUrl, MAX_ITEMS, MAX_LINE_CHARS, MAX_NAME_CHARS, parseNotices } from '../aboutNotices';

// notices.json is a file of the bundle, made from engines.json by fm_audio.py; the screen shows it, and shows it as text. Nothing
// in it is trusted: a string is cut to a length, a link is made only from what can be one, and a field that is not there or is not
// what it should be is left out (never an error).

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const NOTICES = here('../../../../../../../../fm-audio/notices.json');
const present = fs.existsSync(NOTICES);
const real = (): unknown => JSON.parse(fs.readFileSync(NOTICES, 'utf8'));

const DIGESTS = {
    'THIRD_PARTY_NOTICES.txt': 'a'.repeat(64),
    'licenses/BSD-2-Clause-98fmplayer.txt': 'b'.repeat(64),
    'licenses/MIT-musl.txt': 'c'.repeat(64),
    'licenses/CC0-1.0-rhythm-rom.txt': 'd'.repeat(64),
    'licenses/MIT-NCSA-emscripten.txt': 'e'.repeat(64),
    'licenses/Apache-2.0-WITH-LLVM-exception-libcxx.txt': 'f'.repeat(64),
    'licenses/Apache-2.0-WITH-LLVM-exception-libcxxabi.txt': '1'.repeat(64),
    'licenses/Apache-2.0-WITH-LLVM-exception-compiler-rt.txt': '2'.repeat(64),
};

describe('httpsUrl', () => {
    it('gives an https address, and nothing else', () => {
        expect(httpsUrl('https://github.com/myon98/98fmplayer')).toBe('https://github.com/myon98/98fmplayer');
        expect(httpsUrl('HTTPS://Example.com/a%20b')).toBe('https://example.com/a%20b');
        for (const value of ['http://example.com', 'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:x', 'file:///etc/passwd', '//evil.test/x', '/relative', 'github.com/x', 'ftp://x.test', 'https://', 'https://user:pass@example.com/', 'https://user@example.com/', '', ' https://example.com', 'https://exa mple.com', 'https://example.com/a b', 'https://example.com/\u0001', 5, null, undefined, {}, []]) {
            expect(httpsUrl(value), String(value)).toBeNull();
        }
    });

    it('refuses an address longer than a link is', () => {
        expect(httpsUrl(`https://example.com/${'a'.repeat(3000)}`)).toBeNull();
    });
});

describe('bundleFileUrl', () => {
    it('gives the address of a file of the bundle with its digest', () => {
        expect(bundleFileUrl('THIRD_PARTY_NOTICES.txt', DIGESTS)).toBe(`/libs/fm-audio/THIRD_PARTY_NOTICES.txt?v=${'a'.repeat(16)}`);
        expect(bundleFileUrl('licenses/MIT-musl.txt', DIGESTS)).toBe(`/libs/fm-audio/licenses/MIT-musl.txt?v=${'c'.repeat(16)}`);
    });

    it('gives nothing for a path that is not of the bundle: a parent, a root, an address, a path of a file the bundle does not list', () => {
        for (const path of ['../THIRD_PARTY_NOTICES.txt', 'licenses/../THIRD_PARTY_NOTICES.txt', '/THIRD_PARTY_NOTICES.txt', 'https://evil.test/x.txt', '//evil.test/x.txt', 'javascript:alert(1)', 'licenses/unknown.txt', '', 'licenses\\MIT-musl.txt', 'licenses/MIT-musl.txt?x=1', 'licenses/MIT-musl.txt#x', 'licenses//MIT-musl.txt', 7, null]) {
            expect(bundleFileUrl(path as string, DIGESTS), String(path)).toBeNull();
        }
    });

    it('gives nothing for a path that is not a plain path even when the list holds a digest under that very spelling', () => {
        const digest = 'a'.repeat(64);
        const hostile = Object.fromEntries(['../THIRD_PARTY_NOTICES.txt', '/etc/passwd', 'https://evil.test/x.txt', '//evil.test/x', 'licenses/../x.txt', 'a b.txt', 'a?b.txt', 'a#b.txt', '.hidden', 'licenses//x.txt'].map((path) => [path, digest]));
        for (const path of Object.keys(hostile)) expect(bundleFileUrl(path, hostile), path).toBeNull();
    });

    it('gives nothing when the digest is not a digest', () => {
        expect(bundleFileUrl('licenses/MIT-musl.txt', { 'licenses/MIT-musl.txt': 'not-a-digest' })).toBeNull();
        expect(bundleFileUrl('licenses/MIT-musl.txt', { 'licenses/MIT-musl.txt': 'C'.repeat(64) })).toBeNull();
    });
});

describe('parseNotices (the bundle\'s own notices)', () => {
    it.skipIf(!present)('reads what the PMD engine is made of', () => {
        const about = parseNotices(real(), 'pmd', DIGESTS, 'ja');
        expect(about).not.toBeNull();
        expect(about!.title).toContain('PMD');
        expect(about!.license).toBe('BSD-2-Clause AND BSD-3-Clause');
        expect(about!.toolchain).toBe('Emscripten 4.0.10');
        expect(about!.upstreams.map((upstream) => upstream.id)).toEqual(['98fmplayer', 'ymfm']);
        const [fm] = about!.upstreams;
        expect(fm.name).toBe('98fmplayer');
        expect(fm.license).toBe('BSD-2-Clause');
        expect(fm.copyright).toContain('Takamichi Horikawa');
        expect(fm.repo).toEqual({ text: 'https://github.com/myon98/98fmplayer', href: 'https://github.com/myon98/98fmplayer' });
        expect(fm.commit?.text).toMatch(/^[0-9a-f]{40}$/);
        expect(fm.commit?.href).toBe(`https://github.com/myon98/98fmplayer/commit/${fm.commit?.text}`);
        expect(fm.modified).toBe(true);
        expect(fm.patches).toEqual(['patches/98fmplayer-safety.patch', 'patches/98fmplayer-fmp-safety.patch']);
        expect(fm.licenseTextUrl).toBe(`/libs/fm-audio/licenses/BSD-2-Clause-98fmplayer.txt?v=${'b'.repeat(16)}`);
    });

    it.skipIf(!present)('reads the statement of where PMD comes from, in the language asked for, line by line', () => {
        const ja = parseNotices(real(), 'pmd', DIGESTS, 'ja')!.upstreams[0].provenance;
        const en = parseNotices(real(), 'pmd', DIGESTS, 'en-US')!.upstreams[0].provenance;
        expect(ja).toHaveLength(4);
        expect(en).toHaveLength(4);
        expect(ja[0]).toContain('KAJA');
        expect(ja[0]).toContain('再実装');
        expect(ja.join('\n')).toContain('2019-12-25');
        expect(ja.join('\n')).toContain('pmd_ssgeff.h');
        expect(en[0]).toContain('reimplementation');
        expect(en.join('\n')).toContain('2019-12-25');
        expect(en.join('\n')).toContain('does not change the rights');
        // the statement is not a permission: what the file says is shown as it says it, not made into more
        expect(ja.join('\n')).toContain('正式なライセンス文ではなく');
        expect(en.join('\n')).toContain('not a formal license');
    });

    it.skipIf(!present)('reads the data the engine plays from, as the file says it, and the source offer and the notice file', () => {
        const about = parseNotices(real(), 'pmd', DIGESTS, 'ja')!;
        expect(about.samples).toHaveLength(1);
        const [sample] = about.samples;
        expect(sample.title).toContain('リズム音源の代替サンプル');
        expect(sample.license).toBe('CC0-1.0');
        expect(sample.copyright).toContain('waived');
        expect(sample.generator).toBe('rhythm/synth.py');
        expect(sample.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(sample.licenseTextUrl).toBe(`/libs/fm-audio/licenses/CC0-1.0-rhythm-rom.txt?v=${'d'.repeat(16)}`);
        expect(about.sourceOffer).toEqual({ asset: 'fm-audio-sources.tar.gz', path: '/libs/fm-audio-sources.tar.gz', href: '/libs/fm-audio-sources.tar.gz' });
        expect(about.noticesUrl).toBe(`/libs/fm-audio/THIRD_PARTY_NOTICES.txt?v=${'a'.repeat(16)}`);
        expect(about.runtime.map((part) => part.id)).toEqual(['emscripten', 'musl', 'libcxx', 'libcxxabi', 'compiler-rt']);
    });

    it.skipIf(!present)('gives each engine its own upstreams and none of another\'s data', () => {
        const probe = parseNotices(real(), 'ymfm-probe', DIGESTS, 'en')!;
        expect(probe.upstreams.map((upstream) => upstream.id)).toEqual(['ymfm']);
        expect(probe.samples).toEqual([]);
        expect(probe.upstreams[0].provenance).toEqual([]);
    });

    it.skipIf(!present)('says where FMP comes from with the FMP engine (its own lines), and PMD\'s statement only with the PMD engine', () => {
        const fmp = parseNotices(real(), 'fmp', DIGESTS, 'ja')!;
        expect(fmp.title).toContain('FMP');
        expect(fmp.upstreams.map((upstream) => upstream.id)).toEqual(['98fmplayer', 'ymfm']);
        // the engine's lines: what is known, and what could not be confirmed, in the file's words, and no permission claimed
        expect(fmp.provenance).toHaveLength(4);
        expect(fmp.provenance.join('\n')).toContain('Guu');
        expect(fmp.provenance.join('\n')).toContain('確認できませんでした');
        expect(fmp.provenance.join('\n')).toContain('許諾を主張するものではありません');
        const en = parseNotices(real(), 'fmp', DIGESTS, 'en')!.provenance;
        expect(en).toHaveLength(4);
        expect(en.join('\n')).toContain('could not be confirmed');
        expect(en.join('\n')).toContain('claims no permission');
        // KAJA's statement is about the PMD driver: the FMP engine does not hold it, so it does not show it
        expect(fmp.upstreams[0].provenance).toEqual([]);
        expect(fmp.upstreams[0].patches).toEqual(['patches/98fmplayer-safety.patch', 'patches/98fmplayer-fmp-safety.patch']);
        const pmd = parseNotices(real(), 'pmd', DIGESTS, 'ja')!;
        expect(pmd.provenance).toEqual([]);
        expect(pmd.upstreams[0].provenance).toHaveLength(4);
        expect(fmp.samples.map((sample) => sample.id)).toEqual(['rhythm-rom']);
    });

    it.skipIf(!present)('falls back to the other language when the one asked for is not there', () => {
        const notices = real() as { upstreams: Record<string, { provenance?: { ja?: string[]; en?: string[] } }> };
        delete notices.upstreams['98fmplayer'].provenance!.en;
        expect(parseNotices(notices, 'pmd', DIGESTS, 'en')!.upstreams[0].provenance[0]).toContain('KAJA');
    });

    it('gives null for an engine the file does not have, and for what is not a notices file', () => {
        for (const json of [null, undefined, 5, 'x', [], {}, { engines: 'pmd' }, { engines: [] }, { engines: [{ id: 'other' }] }, { engines: [null, 3, 'pmd'] }]) {
            expect(parseNotices(json, 'pmd', DIGESTS, 'ja'), JSON.stringify(json)).toBeNull();
        }
    });

    it('takes no upstream from the object\'s own prototype: a name like __proto__ is not an entry', () => {
        const json = JSON.parse('{"engines":[{"id":"pmd","upstreams":["__proto__","constructor","toString"]}],"upstreams":{}}');
        expect(parseNotices(json, 'pmd', DIGESTS, 'ja')!.upstreams).toEqual([]);
    });

    it('leaves out what is missing or is not what it should be, and never throws', () => {
        const odd = { engines: [{ id: 'pmd', title: 5, license_expression: null, upstreams: 'x', modified: 'yes' }], upstreams: 7, samples: 'no', runtime: [1], source_offer: [], toolchain: 3 };
        const about = parseNotices(odd, 'pmd', DIGESTS, 'ja');
        expect(about).toEqual({ title: '', license: '', toolchain: null, provenance: [], upstreams: [], samples: [], runtime: [], sourceOffer: null, noticesUrl: `/libs/fm-audio/THIRD_PARTY_NOTICES.txt?v=${'a'.repeat(16)}` });
        expect(() => parseNotices({ engines: [{ id: 'pmd', upstreams: [null, 1, {}, 'a'] }], upstreams: { a: null } }, 'pmd', DIGESTS, 'ja')).not.toThrow();
    });

    it('cuts every string to a length, and every list to a number', () => {
        const long = 'x'.repeat(100000);
        const many = Array.from({ length: 500 }, (_, i) => `u${i}`);
        const upstreams = Object.fromEntries(many.map((id) => [id, { name: long, license: long, copyright: long, repo: `https://example.com/${long}`, commit: long, patches: many, provenance: { ja: many.map(() => long), en: [] }, license_text: 'licenses/MIT-musl.txt' }]));
        const about = parseNotices({
            engines: [{ id: 'pmd', title: long, license_expression: long, upstreams: many }],
            upstreams,
            samples: many.map((id) => ({ id, title: long, license: long, copyright: long, generator: long, sha256: long, used_by: ['pmd'] })),
            runtime: Object.fromEntries(many.map((id) => [id, { name: long, license: long, copyright: long }])),
            source_offer: { path: long, asset: long },
            toolchain: { emscripten: long },
        }, 'pmd', DIGESTS, 'ja')!;
        expect(about.title.length).toBeLessThanOrEqual(MAX_NAME_CHARS);
        expect(about.license.length).toBeLessThanOrEqual(MAX_NAME_CHARS);
        expect(about.upstreams).toHaveLength(MAX_ITEMS);
        expect(about.samples).toHaveLength(MAX_ITEMS);
        expect(about.runtime).toHaveLength(MAX_ITEMS);
        for (const upstream of about.upstreams) {
            expect(upstream.name.length).toBeLessThanOrEqual(MAX_NAME_CHARS);
            expect(upstream.copyright.length).toBeLessThanOrEqual(MAX_LINE_CHARS);
            expect(upstream.patches.length).toBeLessThanOrEqual(MAX_ITEMS);
            expect(upstream.patches.every((patch) => patch.length <= MAX_NAME_CHARS)).toBe(true);
            expect(upstream.provenance.length).toBeLessThanOrEqual(MAX_ITEMS);
            expect(upstream.provenance.every((line) => line.length <= MAX_LINE_CHARS)).toBe(true);
            expect(upstream.repo.href).toBeNull();
            expect(upstream.commit?.text.length).toBeLessThanOrEqual(64);
        }
        for (const sample of about.samples) {
            expect(sample.title.length).toBeLessThanOrEqual(MAX_NAME_CHARS);
            expect((sample.sha256 ?? '').length).toBeLessThanOrEqual(64);
        }
        expect(about.toolchain!.length).toBeLessThanOrEqual(MAX_NAME_CHARS);
        expect(about.sourceOffer!.path.length).toBeLessThanOrEqual(MAX_NAME_CHARS);
        expect(about.sourceOffer!.href).toBeNull();
    });

    it('takes the control characters and the characters that reorder text out of every string, and keeps markup as the text it is', () => {
        const about = parseNotices({
            engines: [{ id: 'pmd', title: 'A\u0000B\u001b[31mC‮D<script>alert(1)</script>', license_expression: 'MIT', upstreams: ['u'] }],
            upstreams: { u: { name: '<img src=x onerror=alert(1)>', license: 'L', copyright: 'a\nb\tc', repo: 'x', commit: 'c', provenance: { ja: ['l1 l2'], en: [] } } },
        }, 'pmd', DIGESTS, 'ja')!;
        expect(about.title).toBe('AB[31mCD<script>alert(1)</script>');
        expect(about.upstreams[0].name).toBe('<img src=x onerror=alert(1)>');
        expect(about.upstreams[0].copyright).toBe('a b c');
        expect(about.upstreams[0].provenance).toEqual(['l1l2']);
    });

    it('makes a link only of an https address, whatever the file says', () => {
        const about = parseNotices({
            engines: [{ id: 'pmd', upstreams: ['js', 'http', 'ok', 'cred'] }],
            upstreams: {
                js: { name: 'js', repo: 'javascript:alert(1)', commit: 'a'.repeat(40) },
                http: { name: 'http', repo: 'http://github.com/x/y', commit: 'a'.repeat(40) },
                ok: { name: 'ok', repo: 'https://github.com/x/y', commit: 'a'.repeat(40) },
                cred: { name: 'cred', repo: 'https://u:p@github.com/x/y', commit: 'a'.repeat(40) },
            },
        }, 'pmd', DIGESTS, 'ja')!;
        const byId = Object.fromEntries(about.upstreams.map((upstream) => [upstream.id, upstream]));
        expect(byId.js.repo).toEqual({ text: 'javascript:alert(1)', href: null });
        expect(byId.js.commit?.href).toBeNull();
        expect(byId.http.repo.href).toBeNull();
        expect(byId.http.commit?.href).toBeNull();
        expect(byId.ok.repo.href).toBe('https://github.com/x/y');
        expect(byId.ok.commit?.href).toBe(`https://github.com/x/y/commit/${'a'.repeat(40)}`);
        expect(byId.cred.repo.href).toBeNull();
    });

    it('makes the commit a link only for a 40-digit commit of a repository on github.com', () => {
        const make = (repo: string, commit: string) => parseNotices({ engines: [{ id: 'pmd', upstreams: ['u'] }], upstreams: { u: { name: 'u', repo, commit } } }, 'pmd', DIGESTS, 'ja')!.upstreams[0].commit?.href;
        expect(make('https://github.com/a/b', 'f'.repeat(40))).toBe(`https://github.com/a/b/commit/${'f'.repeat(40)}`);
        expect(make('https://github.com/a/b.git', 'f'.repeat(40))).toBe(`https://github.com/a/b/commit/${'f'.repeat(40)}`);
        expect(make('https://evil.test/a/b', 'f'.repeat(40))).toBeNull();
        expect(make('https://github.com.evil.test/a/b', 'f'.repeat(40))).toBeNull();
        expect(make('https://github.com/a/b', 'f'.repeat(39))).toBeNull();
        expect(make('https://github.com/a/b', 'F'.repeat(40))).toBeNull();
        expect(make('https://github.com/a/b', '../../x')).toBeNull();
    });

    it('makes the source offer\'s link only to the one place the server offers the bundle, never to what the file says otherwise', () => {
        const offer = (path: unknown) => parseNotices({ engines: [{ id: 'pmd' }], source_offer: { path, asset: 'a.tar.gz' } }, 'pmd', DIGESTS, 'ja')!.sourceOffer;
        expect(offer('/libs/fm-audio-sources.tar.gz')?.href).toBe('/libs/fm-audio-sources.tar.gz');
        for (const path of ['/libs/other.tar.gz', 'https://evil.test/libs/fm-audio-sources.tar.gz', '//evil.test/libs/fm-audio-sources.tar.gz', '/libs/fm-audio-sources.tar.gz?x', '../libs/fm-audio-sources.tar.gz', 'javascript:alert(1)', '', 7]) expect(offer(path)?.href ?? null, String(path)).toBeNull();
    });

    it('makes the licence-text link only from a path of the bundle\'s licenses folder that the bundle lists', () => {
        const link = (license_text: unknown) => parseNotices({ engines: [{ id: 'pmd', upstreams: ['u'] }], upstreams: { u: { name: 'u', license_text } } }, 'pmd', DIGESTS, 'ja')!.upstreams[0].licenseTextUrl;
        expect(link('licenses/MIT-musl.txt')).toBe(`/libs/fm-audio/licenses/MIT-musl.txt?v=${'c'.repeat(16)}`);
        for (const path of ['../../etc/passwd', '/etc/passwd', 'https://evil.test/a', 'javascript:alert(1)', 'licenses/../THIRD_PARTY_NOTICES.txt', 'THIRD_PARTY_NOTICES.txt', 'licenses/nothere.txt', 3]) expect(link(path), String(path)).toBeNull();
    });
});
