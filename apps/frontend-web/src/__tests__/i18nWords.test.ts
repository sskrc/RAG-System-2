// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

// The words come a language and a part at a time (i18n.ts, Issue #44). What a failed read must not do is show the keys.

type I18n = typeof import('../i18n');
let failing = false;
const files = { jaTranslation: '../locales/ja/translation.json', jaViewers: '../locales/ja/viewers.json' };

beforeEach(() => {
    vi.resetModules();
    failing = false;
    localStorage.clear();
    localStorage.setItem('rag-ui-language', 'en');
    for (const file of [files.jaTranslation, files.jaViewers]) vi.doUnmock(file);
});

/** `import()` of a catalog whose words cannot be read while `failing`. */
const breakable = (file: string) => vi.doMock(file, async (original) => {
    const words = await original<{ default: object }>();
    return { get default() { if (failing) throw new Error('offline'); return words.default; } };
});

const load = async (): Promise<I18n> => {
    const module = await import('../i18n');
    await module.firstWords;
    return module;
};

it('reads the language shown only, and the viewers\' words with a viewer', async () => {
    const { default: i18n, withViewerWords } = await load();
    expect(i18n.t('common.loading')).not.toBe('common.loading');
    expect(i18n.t('chat.title')).not.toBe('chat.title');
    expect(i18n.hasResourceBundle('ja', 'translation')).toBe(false);
    expect(i18n.hasResourceBundle('en', 'viewers')).toBe(false);
    await expect(withViewerWords(async () => 'the viewer')).resolves.toBe('the viewer');
    expect(i18n.t('preview.fmMusic.muc.name')).not.toBe('preview.fmMusic.muc.name');
});

it('changes the language once its words are in, the viewers\' too when one was opened', async () => {
    const { default: i18n, setOwnUiLanguage, withViewerWords } = await load();
    const opened = withViewerWords(async () => undefined);
    const changed = setOwnUiLanguage('ja');
    expect(i18n.language).toBe('en');
    await Promise.all([opened, changed]);
    expect(i18n.language).toBe('ja');
    for (const catalog of ['translation', 'chat', 'viewers']) expect(i18n.hasResourceBundle('ja', catalog), catalog).toBe(true);
});

it('shows the last of two languages asked for', async () => {
    const { default: i18n, setOwnUiLanguage } = await load();
    await Promise.all([setOwnUiLanguage('ja'), setOwnUiLanguage('en')]);
    expect(i18n.language).toBe('en');
});

it('keeps the language shown when the other\'s words cannot be read, and reads them the next time', async () => {
    breakable(files.jaTranslation);
    const { default: i18n, setOwnUiLanguage } = await load();
    failing = true;
    await expect(setOwnUiLanguage('ja')).rejects.toThrow('offline');
    expect(i18n.language).toBe('en');
    failing = false;
    await setOwnUiLanguage('ja');
    expect(i18n.language).toBe('ja');
});

it('fails to open a viewer whose words cannot be read', async () => {
    localStorage.setItem('rag-ui-language', 'ja');
    breakable(files.jaViewers);
    const { withViewerWords } = await load();
    failing = true;
    await expect(withViewerWords(async () => 'the viewer')).rejects.toThrow('offline');
});

it('says so when the first page\'s words cannot be read', async () => {
    localStorage.setItem('rag-ui-language', 'ja');
    breakable(files.jaTranslation);
    failing = true;
    await expect((await import('../i18n')).firstWords).rejects.toThrow('offline');
});
