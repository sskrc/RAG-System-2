// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShortcutProvider } from '../../../../../../shortcuts';
import FmVoiceFileViewer from '../FmVoiceFileViewer';
import type { VoiceFileFormat } from '../voiceFileSniff';
import { dmpFile, opmFile, opmText, opmVoice, tfiFile, y12File } from './voiceFileFixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The words of the screen are its translation keys (and the values they are given), so a test names the state.
vi.mock('react-i18next', () => {
    const t = (key: string, values?: Record<string, unknown>) => (values ? `${key}|${JSON.stringify(values)}` : key);
    return { useTranslation: () => ({ t }) };
});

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

const mount = (format: VoiceFileFormat, song: Uint8Array) =>
    act(() => root.render(<ShortcutProvider><FmVoiceFileViewer format={format} song={song} filename={`voice.${format}`} /></ShortcutProvider>));
const qa = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)];

describe('the voice-file viewer', () => {
    it('shows an .opm bank: a list of its voices, the operators M1 C1 M2 C2 with their numbers, an envelope for each, and no player', () => {
        mount('opm', opmFile(3));
        expect(qa('nav button').map((el) => el.textContent)).toEqual(['1Voice 0', '2Voice 1', '3Voice 2']);
        expect(qa('tbody tr').map((row) => row.querySelector('th')?.textContent)).toEqual(['M1', 'C1', 'M2', 'C2']);
        expect(qa('thead th').map((th) => th.textContent)).toEqual(['', 'AR', 'D1R', 'D2R', 'RR', 'D1L', 'TL', 'KS', 'MUL', 'DT', 'DT2', 'AM']);
        expect(qa('tbody tr')[1].textContent).toBe('C1' + ['31', '5', '2', '7', '4', '0', '1', '2', '+3', '0', '1'].join(''));
        expect(qa('svg[role="img"]').length).toBe(5);
        expect(qa('polyline')).toHaveLength(4);
        expect(host.textContent).toContain('preview.fmVoiceFiles.displayOnly');
        expect(qa('button[aria-label]').filter((el) => /^[A-G]#?\d$/.test(el.getAttribute('aria-label') ?? ''))).toEqual([]);
        // another voice is chosen
        act(() => qa('nav button')[2].click());
        expect(qa('h3')[0].textContent).toBe('Voice 2');
        expect(qa('nav button')[2].getAttribute('aria-pressed')).toBe('true');
    });

    it('shows the other formats without a list, with the SSG-EG column where the format has one, and a note of the detune', () => {
        mount('tfi', tfiFile());
        expect(qa('nav')).toHaveLength(0);
        expect(qa('thead th').map((th) => th.textContent)).toContain('SSG-EG');
        expect(qa('tbody tr')).toHaveLength(4);
        expect(host.textContent).toContain('preview.fmVoiceFiles.detuneNote');
        mount('dmp', dmpFile(8));
        expect(qa('thead th').map((th) => th.textContent)).toEqual(expect.arrayContaining(['DT2', 'SSG-EG']));
        expect(host.textContent).toContain('YM2151');
    });

    it('draws no algorithm for a .y12, whose blocks are not known to be operators 1 to 4', () => {
        mount('y12', y12File());
        expect(qa('tbody tr').map((row) => row.querySelector('th')?.textContent)).toEqual(['#1', '#2', '#3', '#4']);
        expect(host.textContent).toContain('preview.fmVoiceFiles.orderUnknown');
        expect(qa('svg[role="img"]').map((el) => el.getAttribute('aria-label')?.startsWith('preview.fmVoiceFiles.algorithmLabel'))).not.toContain(true);
    });

    it('says what is wrong with a file: a field out of range, a line that is not read, and a file that gives no voice', () => {
        const lines = opmVoice(0, 'Loud');
        lines[3] = 'M1: 99 5 0 7 4 200 1 1 3 0 0';
        mount('opm', opmText([...lines, ...opmVoice(1, 'Torn').slice(0, 4)]));
        expect(host.textContent).toContain('preview.fmVoiceFiles.warnings|{"count":2,"fields":"M1 AR, M1 TL"}');
        expect(host.textContent).toContain('preview.fmVoiceFiles.problem.incomplete|{"line":8}');
        mount('opm', opmText(['// nothing']));
        expect(host.textContent).toBe('preview.fmVoiceFiles.error.empty');
        mount('tfi', new Uint8Array(3));
        expect(host.textContent).toBe('preview.fmVoiceFiles.error.size');
    });
});
