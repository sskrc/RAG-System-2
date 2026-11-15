// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShortcutProvider } from '../../../../../../shortcuts';
import { FmMusicSource } from '../FmMusicSource';
import { FM_ENGINES, type FmEngineRow } from '../fmEngines';
import { SYX_FILE_MAX } from '../syxSniff';
import { createSyxView } from '../syxView';
import { fakePage, type FakePage } from './fakeEnvironment';
import { voiceBuilder, type VoiceBuilder } from './syxFixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../aboutLoader', () => ({ loadAbout: async () => ({ kind: 'failed' as const }) }));
vi.mock('react-i18next', () => {
    const t = (key: string, values?: Record<string, unknown>) => (values ? `${key}|${JSON.stringify(values)}` : key);
    return { useTranslation: () => ({ t, i18n: { language: 'ja' } }) };
});

// The source for a `.syx` file: the registry's two rows (the DX7's and the four-operator machines'), the file read as a song is, and the voice viewer where a song's viewer would be.

let host: HTMLDivElement;
let root: Root;
let page: FakePage;
let b: VoiceBuilder;

beforeEach(async () => {
    b = await voiceBuilder();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const settle = async () => {
    await act(async () => {
        for (let i = 0; i < 40; i++) await Promise.resolve();
    });
};

function mount(file: Uint8Array, { filename = 'bank.syx', fileSizeBytes = 0 }: { filename?: string; fileSizeBytes?: number } = {}) {
    page = fakePage();
    // the page's own two rows, with the real engine views swapped for ones on the fake page
    const rows: FmEngineRow[] = FM_ENGINES.filter((row) => row.id.startsWith('syx-')).map((row) => ({
        ...row,
        load: async () => createSyxView(row.id === 'syx-dx7' ? 'dx7' : 'tx81z', () => page.env),
    }));
    const fetcher = vi.fn(async () => new Response(file as unknown as BodyInit, { headers: { 'Content-Length': String(file.length) } }));
    act(() => root.render(
        <ShortcutProvider>
            <FmMusicSource fileUuid="uuid-1" filename={filename} fileSizeBytes={fileSizeBytes} engines={rows} fetcher={fetcher} />
        </ShortcutProvider>,
    ));
    return fetcher;
}

describe('the source of a bank of voices', () => {
    it('gives the DX7\'s bank to the voice viewer, and the engine the file as it is', async () => {
        const song = b.bulkDump('dx7', Array.from({ length: 32 }, (_, i) => b.dx7Voice({ name: `V${i}` })));
        mount(song);
        await settle();
        expect(host.querySelectorAll('nav button')).toHaveLength(32);
        expect(host.querySelectorAll('button[aria-label^="C"]').length).toBeGreaterThan(0);
        expect(Array.from(page.worker().sent('load')[0].song)).toEqual(Array.from(song));
        expect(host.textContent).not.toContain('preview.fmMusic.error');
    });

    it('gives the four-operator banks to the voice viewer too, by the format byte', async () => {
        mount(b.bulkDump('tx81z', Array.from({ length: 32 }, (_, i) => b.tx81zVoice({ name: `T${i}` }))), { filename: 'TX81Z.SYX' });
        await settle();
        expect(host.querySelectorAll('nav button')).toHaveLength(32);
        expect(host.querySelector('svg[role="img"]')).not.toBeNull();
    });

    it('says a .syx file that is no voice dump is not a song of the viewer, and a file that is too large is out of range', async () => {
        mount(new TextEncoder().encode('MThd just a MIDI file, not a bank'));
        await settle();
        expect(host.textContent).toBe('preview.fmMusic.error.format');
        expect(page.workers).toHaveLength(0);
        act(() => root.unmount());
        root = createRoot(host);
        mount(b.bulkDump('dx7', [b.dx7Voice()]), { fileSizeBytes: SYX_FILE_MAX + 1 });
        await settle();
        expect(host.textContent).toBe('preview.fmMusic.error.size');
    });
});
