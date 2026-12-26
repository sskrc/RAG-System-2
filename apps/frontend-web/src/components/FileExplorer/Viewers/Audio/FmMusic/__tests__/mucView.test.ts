import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import i18n from '../../../../../../i18n';
import type { FmSongInfo } from '../engine-protocol';
import { compileMuc } from '../mucCompile';
import { diagnosticLines, MUC_LAYOUT, MUC_TEXT } from '../mucCore';
import { MUC_CHANNELS, createMucView, decodeMucFrame, diagnosticText, mucLine, mucSongText } from '../mucView';
import { PMD_LAYOUT_KEYS } from '../pmdState';
import { CATALOGS } from '../../../../../../locales/__tests__/catalogs';
import { textBytes } from './mucTestSupport';

const encode = (text: string) => new TextEncoder().encode(text);
const keys = (key: string) => key;

beforeAll(() => {
    for (const language of ['en', 'ja'] as const) i18n.addResourceBundle(language, 'viewers', CATALOGS[language].viewers);
});

describe('the MUCOM88 MML view', () => {
    it('is the PMD screen\'s channels (the state words are PMD\'s layout), with the YM2608, the rhythm ROM, and a name that says it is a compatible player', async () => {
        const view = createMucView(() => { throw new Error('not made here'); });
        expect(view.id).toBe('muc');
        // the name is read when it is drawn, in the language of the page
        await i18n.changeLanguage('ja');
        expect(view.name).toBe('MUCOM88 MML (互換・近似)');
        await i18n.changeLanguage('en');
        expect(view.name).toBe('MUCOM88 MML (compatible, approximate)');
        await i18n.changeLanguage('ja');
        expect(view.chips).toEqual(['YM2608']);
        expect(view.features).toEqual({ mute: true, seek: true, loops: true, rhythmRom: true });
        expect(view.channels).toBe(MUC_CHANNELS);
        expect(MUC_CHANNELS.map((spec) => spec.id)).toContain('rhythm');
        expect(PMD_LAYOUT_KEYS.every((key) => key in MUC_LAYOUT)).toBe(true);
        // a mask for FM1 and the SSG: the chip's own bits
        expect(view.maskFor(new Set(['fm1', 'ssg2']))).toEqual({ opna: 0x0001 | 0x0080, ppz8: 0 });
        expect(view.maskFor(new Set(['rhythm', 'adpcm']))).toEqual({ opna: 0x7e00 | 0x8000, ppz8: 0 });
    });

    it('gives no tempo (the state has timer B only), and reads the words the core makes', () => {
        const words = new Uint32Array(MUC_LAYOUT.stateWords);
        words[2] = 1;
        const o = MUC_LAYOUT.trackOff;
        words[o] = 1;
        words[o + 4] = 4 * 16 + 9;
        words[o + 7] = 12;
        const frame = decodeMucFrame({ epoch: 1, startFrame: 0, frames: 4096, state: words }, { id: 'muc', sampleRate: 55467, stateLayout: { ...MUC_LAYOUT } });
        expect(frame.tempo).toBeNull();
        expect(frame.loopCount).toBe(1);
        expect(frame.channels.fm1).toMatchObject({ active: true, noteText: 'o4A', note: 57, volume: 12 });
    });
});

describe('the song\'s text', () => {
    it('is the tags, and a memo that says first what this player is, then the comment, then what was said of the file, each with its line and column', () => {
        const program = compileMuc(textBytes('#title Name\n#composer Me\n#author Arr\n#comment a note\nA c z\nB   o9\n'));
        const info: FmSongInfo = {
            text: [encode('Name'), encode('Me'), encode('Arr'), encode('a note'), ...diagnosticLines(program)],
            tones: [],
            companions: [],
        };
        const text = mucSongText(info, keys);
        expect(text).toMatchObject({ title: 'Name', composer: 'Me', arranger: 'Arr' });
        expect(text.memo[0]).toBe('preview.fmMusic.muc.approximate');
        expect(text.memo[1]).toBe('a note');
        expect(text.memo.slice(2)).toEqual([
            'preview.fmMusic.muc.kind.error preview.fmMusic.muc.at: preview.fmMusic.muc.diag.syntax',
            'preview.fmMusic.muc.kind.error preview.fmMusic.muc.at: preview.fmMusic.muc.diag.range',
        ]);
        expect(MUC_TEXT.diagnostics).toBe(4);
    });

    it('gives the header a line that is there for as long as the song is open: an approximation, how many commands are not played, how many are wrong', async () => {
        const program = compileMuc(textBytes('A c s5 d J e z\nB o9 f\n'));
        const info: FmSongInfo = { text: [encode('x'), encode(''), encode(''), encode(''), ...diagnosticLines(program)], tones: [], companions: [] };
        expect(mucSongText(info, keys).caveat).toBe('preview.fmMusic.muc.caveat preview.fmMusic.muc.caveatUnsupported preview.fmMusic.muc.caveatErrors');
        // with nothing wrong it is the first sentence alone
        expect(mucSongText({ text: [], tones: [], companions: [] }, keys).caveat).toBe('preview.fmMusic.muc.caveat');
        await i18n.changeLanguage('ja');
        expect(mucSongText(info).caveat).toBe('MUCOM88 の MML を自前の互換で鳴らす近似のプレイヤーです。音は原本と違います。 未対応のコマンド 2 件は鳴りません。 エラー 2 件。');
        await i18n.changeLanguage('en');
        expect(mucSongText(info).caveat).toContain('2 unsupported command(s) are not played.');
        await i18n.changeLanguage('ja');
    });

    it('drops what hides or reorders text, cuts what is long, and tolerates missing and hostile lines', () => {
        expect(mucLine(encode('a‮b\u0000c​d'))).toBe('abcd');
        expect(mucLine(encode('x'.repeat(5000))).length).toBe(512);
        expect(mucLine(null)).toBe('');
        expect(mucLine(new Uint8Array([0xff, 0xfe, 0x41]))).toBe('��A');
        expect(diagnosticText(encode('garbage'), keys)).toBeNull();
        expect(diagnosticText(encode('error\t0\t0\tmore\t5'), keys)).toBe('preview.fmMusic.muc.kind.error: preview.fmMusic.muc.diag.more');
        const info: FmSongInfo = { text: [], tones: [], companions: [] };
        expect(mucSongText(info, keys)).toMatchObject({ title: '', composer: '', arranger: '' });
    });

    it('says in both languages, for every code the compiler gives, what it is; an unsupported command says it is not supported, with its place', async () => {
        const source = fs.readFileSync(fileURLToPath(new URL('../mucCompile.ts', import.meta.url)), 'utf8');
        const codes = new Set<string>(['tag-voice', 'tag-pcm', 'more', 'other']);
        for (const match of source.matchAll(/\.add\(\s*'(?:error|warning|unsupported|info)',\s*[^,]+(?:\([^)]*\))?[^,]*,\s*'([a-z-]+)'/g)) codes.add(match[1]);
        for (const match of source.matchAll(/this\.error\(\s*'([a-z-]+)'/g)) codes.add(match[1]);
        expect(codes.size).toBeGreaterThan(25);
        for (const language of ['ja', 'en']) {
            await i18n.changeLanguage(language);
            for (const code of codes) {
                const sentence = i18n.t(`preview.fmMusic.muc.diag.${code}`, { arg: 'X' });
                expect(sentence, `${language} ${code}`).not.toContain('preview.fmMusic');
                expect(sentence.length, `${language} ${code}`).toBeGreaterThan(3);
            }
        }
        await i18n.changeLanguage('ja');
        const line = diagnosticLines(compileMuc(textBytes('A c s5 d\n')))[0];
        expect(diagnosticText(line)).toBe('未対応 行 1 桁 5: s: このコマンドは未対応です (鳴らしません)');
        await i18n.changeLanguage('en');
        expect(diagnosticText(line)).toBe('Unsupported line 1, column 5: s: this command is not supported (it is not played)');
        expect(mucSongText({ text: [], tones: [], companions: [] }).memo[0]).toContain('approximation');
        await i18n.changeLanguage('ja');
        expect(mucSongText({ text: [], tones: [], companions: [] }).memo[0]).toContain('近似');
    });
});
