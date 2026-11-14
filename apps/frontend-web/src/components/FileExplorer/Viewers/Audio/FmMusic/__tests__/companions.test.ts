import { describe, expect, it } from 'vitest';
import {
    cleanCompanionName,
    cleanCompanionStem,
    companionCandidates,
    fetchUserRhythmRom,
    MAX_CANDIDATES,
    MAX_COMPANIONS,
    resolveCompanions,
    USER_RHYTHM_ROM_NAME,
    type RelativeAnswer,
    type RelativeReader,
} from '../companions';
import { FM_ENGINES } from '../fmEngines';
import { RHYTHM_ROM_SIZE } from '../rhythmRom';
import type { FmCompanion } from '../engine-protocol';

// The names a song gives its files are the song's bytes: nothing the song says is trusted to be a name (fm-music-viewer-2026-11-14.md 3.6).

const sjis = (...bytes: number[]) => Uint8Array.from(bytes);
const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const RULES = FM_ENGINES[0].companionSlots;

describe('cleanCompanionName', () => {
    it('takes a plain name, and drops the spaces the engine leaves after it', () => {
        expect(cleanCompanionName(ascii('TEST'))).toEqual({ kind: 'name', name: 'TEST' });
        expect(cleanCompanionName(ascii('TEST    '))).toEqual({ kind: 'name', name: 'TEST' });
        expect(cleanCompanionName(ascii('my_pcm-1'))).toEqual({ kind: 'name', name: 'my_pcm-1' });
    });

    it('takes a name in Shift_JIS', () => {
        expect(cleanCompanionName(sjis(0x83, 0x65, 0x83, 0x58, 0x83, 0x67))).toEqual({ kind: 'name', name: 'テスト' });
    });

    it('says an empty name is no name', () => {
        expect(cleanCompanionName(new Uint8Array(0))).toEqual({ kind: 'empty' });
        expect(cleanCompanionName(ascii('        '))).toEqual({ kind: 'empty' });
    });

    it('refuses what could reach another place: a slash, a backslash, dots, a drive, a UNC name, an absolute path', () => {
        for (const text of ['../x', '..', '.', 'a/b', 'a\\b', '/etc/passwd', '\\\\host\\s', 'C:', 'C:X', 'A:B', 'a.b', '.hid', '~x/y']) {
            expect(cleanCompanionName(ascii(text)).kind, text).toBe('invalid');
        }
    });

    it('refuses controls, NUL and DEL, the characters of a path pattern, and bytes that are no character', () => {
        for (const bytes of [[0x41, 0x00, 0x42], [0x41, 0x01], [0x1b, 0x5b], [0x41, 0x7f], [0x41, 0x0a], [0x41, 0x09], [0x2a], [0x3f], [0x22], [0x3c], [0x3e], [0x7c], [0x81], [0x41, 0x81]]) {
            expect(cleanCompanionName(Uint8Array.from(bytes)).kind, bytes.join(' ')).toBe('invalid');
        }
    });

    it('refuses a tab or a line break inside a name, not only at its ends', () => {
        for (const bytes of [[0x41, 0x09, 0x42], [0x41, 0x0a, 0x42], [0x41, 0x0d, 0x42], [0x41, 0x0b, 0x42]]) {
            expect(cleanCompanionName(Uint8Array.from(bytes)).kind, bytes.join(' ')).toBe('invalid');
        }
        expect(cleanCompanionStem('A\tB', { maxChars: 12, dots: false })).toBeNull();
        expect(cleanCompanionStem('A\nB', { maxChars: 12, dots: false })).toBeNull();
    });

    it('counts a name\'s length in bytes as DOS did: twelve bytes of full-width characters are a name, fourteen are not', () => {
        const kana = (count: number) => Uint8Array.from({ length: count }, (_, i) => (i % 2 === 0 ? 0x83 : 0x41 + (i >> 1)));
        expect(cleanCompanionName(kana(12)).kind).toBe('name');
        expect(cleanCompanionName(kana(14)).kind).toBe('invalid');
    });

    it('refuses a name longer than a DOS name (a song file is not the place for a long one)', () => {
        expect(cleanCompanionName(ascii('ABCDEFGH')).kind).toBe('name');
        expect(cleanCompanionName(ascii('ABCDEFGHIJKL')).kind).toBe('name');
        expect(cleanCompanionName(ascii('ABCDEFGHIJKLM')).kind).toBe('invalid');
        expect(cleanCompanionName(new Uint8Array(5000).fill(0x41)).kind).toBe('invalid');
    });

    it('shows an invalid name with what is not printable taken out, and short', () => {
        const result = cleanCompanionName(ascii('A\u0001\u001bB/C'));
        expect(result).toEqual({ kind: 'invalid', shown: 'AB/C' });
        const long = cleanCompanionName(new Uint8Array(5000).fill(0x41));
        expect(long.kind === 'invalid' && long.shown.length).toBeLessThanOrEqual(24);
    });
});

describe('cleanCompanionStem (a name as text)', () => {
    it('refuses what reorders or hides the text around it, and a leading or trailing space', () => {
        for (const text of ['A‮B', 'A​B', 'A﻿B', 'A B', 'A⁦B', ' A', 'A ', ' ']) {
            expect(cleanCompanionStem(text, { maxChars: 12, dots: false }), JSON.stringify(text)).toBeNull();
        }
    });

    it('keeps a name in its composed form', () => {
        const decomposed = 'ガ'.normalize('NFD');
        expect(decomposed).not.toBe('ガ');
        expect(cleanCompanionStem(decomposed, { maxChars: 12, dots: false })).toBe('ガ');
    });

    it('lets a song\'s own file name have dots, but never be a dot', () => {
        expect(cleanCompanionStem('a.b', { maxChars: 64, dots: true })).toBe('a.b');
        for (const text of ['.', '..', '', '...']) expect(cleanCompanionStem(text, { maxChars: 64, dots: true }), text).toBeNull();
    });
});

describe('companionCandidates', () => {
    it('tries the name as the song wrote it, then upper case, then lower case, then the song\'s own name', () => {
        expect(companionCandidates('Test', ['PPC'], 'Song.m2')).toEqual([
            'Test.PPC', 'TEST.PPC', 'test.ppc', 'Test.ppc',
            'Song.PPC', 'SONG.PPC', 'song.ppc',
        ]);
    });

    it('does not ask twice for the same name', () => {
        expect(companionCandidates('TEST', ['PPC'], 'TEST.M2')).toEqual(['TEST.PPC', 'test.ppc', 'TEST.ppc']);
    });

    it('tries each extension of a bank in its order, in each case', () => {
        expect(companionCandidates('PCM', ['PZI', 'PVI'], 'a.m')).toEqual([
            'PCM.PZI', 'PCM.PVI', 'pcm.pzi', 'pcm.pvi', 'PCM.pzi', 'PCM.pvi',
            'a.PZI', 'a.PVI', 'A.PZI', 'A.PVI', 'a.pzi', 'a.pvi',
        ]);
    });

    it('asks for both normalizations of a name that has them, the composed one first', () => {
        const composed = 'ガ';
        const decomposed = composed.normalize('NFD');
        const list = companionCandidates(composed, ['PPC'], 'x.m2');
        expect(list[0]).toBe('ガ.PPC');
        expect(list).toContain(`${decomposed}.PPC`);
        expect(list.indexOf('ガ.PPC')).toBeLessThan(list.indexOf(`${decomposed}.PPC`));
    });

    it('never asks for more than the limit, never for a name that is not a file name of its own', () => {
        for (const name of ['A', 'Abc', 'テスト', 'ガ', 'AbCdEfGhIjKl']) {
            for (const extensions of [['PPC'], ['PZI', 'PVI']]) {
                const list = companionCandidates(name, extensions, 'Some.Song.m2');
                expect(list.length).toBeLessThanOrEqual(MAX_CANDIDATES);
                expect(new Set(list).size).toBe(list.length);
                for (const candidate of list) {
                    expect(candidate).not.toMatch(/[/\\]/);
                    expect(Array.from(candidate).every((char) => (char.codePointAt(0) ?? 0) >= 0x20)).toBe(true);
                    expect(candidate).not.toBe('.');
                    expect(candidate.startsWith('..')).toBe(false);
                }
            }
        }
    });

    it('is cut at the limit, for a list of extensions longer than any engine has', () => {
        expect(companionCandidates('Abc', ['A', 'B', 'C', 'D', 'E', 'F'], 'Song.m2')).toHaveLength(MAX_CANDIDATES);
    });

    it('leaves out the song\'s own name when that is not a file name it can use', () => {
        for (const songFile of ['..m2', '.m2', 'a\\b.m2', 'x\u0000y.m2', `${'a'.repeat(200)}.m2`, 'a‮b.m2', '']) {
            const list = companionCandidates('Test', ['PPC'], songFile);
            expect(list, songFile).toEqual(['Test.PPC', 'TEST.PPC', 'test.ppc', 'Test.ppc']);
        }
    });

    it('takes the song\'s name from the last segment and drops its last extension', () => {
        expect(companionCandidates('Test', ['PPC'], 'dir/Song.m2').slice(4)).toEqual(['Song.PPC', 'SONG.PPC', 'song.ppc']);
        expect(companionCandidates('Test', ['PPC'], 'A.B.mz').slice(4)).toEqual(['A.B.PPC', 'a.b.ppc']);
    });
});

// ── what is asked of the server

class FakeReader implements RelativeReader {
    calls: { path: string; limit: number; onLarge: string }[] = [];
    constructor(private readonly files: Record<string, RelativeAnswer>, private readonly fallback: RelativeAnswer = { kind: 'missing' }) {}
    async read(path: string, limit: number, onLarge: 'refuse' | 'prefix', signal?: AbortSignal): Promise<RelativeAnswer> {
        this.calls.push({ path, limit, onLarge });
        this.onRead?.(signal);
        return this.files[path] ?? this.fallback;
    }
    onRead?: (signal?: AbortSignal) => void;
}

const needed = (slot: number, name: string, status: FmCompanion['status'] = 'needed'): FmCompanion => ({ slot, nameBytes: ascii(name), status });
const found = (...bytes: number[]): RelativeAnswer => ({ kind: 'found', bytes: Uint8Array.from(bytes) });

describe('resolveCompanions', () => {
    it('asks for the candidates in order and stops at the first that is there', async () => {
        const reader = new FakeReader({ 'TEST.PPC': found(1, 2, 3) });
        const result = await resolveCompanions([needed(0, 'test')], RULES, 'Song.m2', reader);
        expect(reader.calls.map((call) => call.path)).toEqual(['test.PPC', 'TEST.PPC']);
        expect(result.files).toEqual([{ slot: 0, bytes: Uint8Array.from([1, 2, 3]) }]);
        expect(result.problems).toEqual([]);
    });

    it('asks for no file larger than the engine takes in that slot, and says it refuses a larger one', async () => {
        const reader = new FakeReader({});
        await resolveCompanions([needed(0, 'A'), needed(1, 'B')], RULES, 'S.m2', reader);
        expect(reader.calls.filter((call) => call.path.startsWith('A')).every((call) => call.limit === RULES[0].maxBytes && call.onLarge === 'refuse')).toBe(true);
        expect(reader.calls.filter((call) => call.path.startsWith('B')).every((call) => call.limit === RULES[1].maxBytes && call.onLarge === 'refuse')).toBe(true);
    });

    it('does not ask for a file the engine has, has refused, or does not play', async () => {
        const reader = new FakeReader({});
        const result = await resolveCompanions([needed(0, 'A', 'loaded'), needed(1, 'B', 'broken'), needed(2, 'C', 'unsupported'), needed(3, 'D')], RULES, 'S.m2', reader);
        expect(reader.calls).toEqual([]);
        expect(result).toEqual({ files: [], problems: [] });
    });

    it('does not ask at all for a name that is not a name, and says so', async () => {
        const reader = new FakeReader({});
        const result = await resolveCompanions([needed(0, '../../secret'), needed(1, 'A/B'), needed(2, 'C:')], RULES, 'S.m2', reader);
        expect(reader.calls).toEqual([]);
        expect(result.files).toEqual([]);
        expect(result.problems.map((problem) => [problem.slot, problem.reason])).toEqual([[0, 'invalid'], [1, 'invalid'], [2, 'invalid']]);
    });

    it('says a file that is larger than the engine takes is too large, and asks for no other name', async () => {
        const reader = new FakeReader({ 'TEST.PPC': { kind: 'tooLarge' } });
        const result = await resolveCompanions([needed(0, 'TEST')], RULES, 'S.m2', reader);
        expect(reader.calls.map((call) => call.path)).toEqual(['TEST.PPC']);
        expect(result.problems).toEqual([{ slot: 0, name: 'TEST', reason: 'tooLarge' }]);
        expect(result.files).toEqual([]);
    });

    it('says a file that could not be read could not be read, and asks for no other name', async () => {
        const reader = new FakeReader({ 'TEST.PPC': { kind: 'unreadable' } });
        const result = await resolveCompanions([needed(0, 'TEST')], RULES, 'S.m2', reader);
        expect(reader.calls).toHaveLength(1);
        expect(result.problems).toEqual([{ slot: 0, name: 'TEST', reason: 'unreadable' }]);
    });

    it('stops asking for anything once a share says it has no neighbours', async () => {
        const reader = new FakeReader({}, { kind: 'shared' });
        const result = await resolveCompanions([needed(0, 'A'), needed(1, 'B'), needed(2, 'C')], RULES, 'S.m2', reader);
        expect(reader.calls).toHaveLength(1);
        expect(result.problems.map((problem) => [problem.slot, problem.reason])).toEqual([[0, 'shared'], [1, 'shared'], [2, 'shared']]);
    });

    it('says nothing when a name is not there under any spelling (the screen already says it is not found)', async () => {
        const reader = new FakeReader({});
        const result = await resolveCompanions([needed(0, 'GONE')], RULES, 'Song.m2', reader);
        expect(result).toEqual({ files: [], problems: [] });
        expect(reader.calls.length).toBe(companionCandidates('GONE', ['PPC'], 'Song.m2').length);
    });

    it('reads a file two slots name once', async () => {
        const reader = new FakeReader({ 'PCM.PZI': found(9, 9) });
        const result = await resolveCompanions([needed(1, 'PCM'), needed(2, 'PCM')], RULES, 'S.m2', reader);
        expect(reader.calls.filter((call) => call.path === 'PCM.PZI')).toHaveLength(1);
        expect(result.files.map((file) => file.slot)).toEqual([1, 2]);
        expect(result.files[0].bytes).toEqual(Uint8Array.from([9, 9]));
        expect(result.files[1].bytes).toEqual(Uint8Array.from([9, 9]));
    });

    it('reads a name that is missing from two slots through its spellings once', async () => {
        const reader = new FakeReader({});
        await resolveCompanions([needed(1, 'NONE'), needed(2, 'NONE')], RULES, 'S.m2', reader);
        expect(reader.calls.length).toBe(companionCandidates('NONE', ['PZI', 'PVI'], 'S.m2').length);
    });

    it('takes a slot once, and no more slots than the limit', async () => {
        const reader = new FakeReader({});
        const many = [needed(0, 'A'), needed(0, 'B'), ...Array.from({ length: 20 }, (_, i) => needed(1 + (i % 2), `N${i}`))];
        await resolveCompanions(many, RULES, 'S.m2', reader);
        const names = new Set(reader.calls.map((call) => call.path.replace(/\..*$/, '').toUpperCase()));
        expect(names.size).toBeLessThanOrEqual(MAX_COMPANIONS);
        expect(reader.calls.length).toBeLessThanOrEqual(MAX_COMPANIONS * MAX_CANDIDATES);
        expect(reader.calls.some((call) => call.path.startsWith('B'))).toBe(false);
    });

    it('asks for a name\'s other case when the file is spelled differently from the song', async () => {
        const reader = new FakeReader({ 'drums.pzi': found(5) });
        const result = await resolveCompanions([needed(1, 'Drums')], RULES, 'S.m2', reader);
        expect(result.files).toEqual([{ slot: 1, bytes: Uint8Array.from([5]) }]);
    });

    it('falls back to the file named like the song when the named file is not there', async () => {
        const reader = new FakeReader({ 'Song.PPC': found(7) });
        const result = await resolveCompanions([needed(0, 'OTHER')], RULES, 'Song.m2', reader);
        expect(result.files).toEqual([{ slot: 0, bytes: Uint8Array.from([7]) }]);
    });
});

describe('resolveCompanions with a signal', () => {
    it('hands the signal to every read, and stops asking when it has fired: nothing more is asked for a song that is left', async () => {
        const controller = new AbortController();
        const reader = new FakeReader({});
        const signals: (AbortSignal | undefined)[] = [];
        reader.onRead = (signal) => { signals.push(signal); if (signals.length === 2) controller.abort(); };
        const result = await resolveCompanions([needed(0, 'GONE'), needed(1, 'ALSO')], RULES, 'Song.m2', reader, controller.signal);
        expect(reader.calls).toHaveLength(2);
        expect(signals.every((signal) => signal === controller.signal)).toBe(true);
        expect(result).toEqual({ files: [], problems: [] });
    });

    it('asks for nothing when the signal has fired already', async () => {
        const controller = new AbortController();
        controller.abort();
        const reader = new FakeReader({});
        await resolveCompanions([needed(0, 'A')], RULES, 'S.m2', reader, controller.signal);
        expect(reader.calls).toEqual([]);
        expect(await fetchUserRhythmRom(reader, controller.signal)).toBeNull();
        expect(reader.calls).toEqual([]);
    });

    it('reports nothing once the signal has fired, not even the problems of the names it has not looked at (a name that cannot be a file name)', async () => {
        const controller = new AbortController();
        const reader = new FakeReader({});
        reader.onRead = () => controller.abort();
        const result = await resolveCompanions([needed(0, 'GONE'), needed(1, 'A/B'), needed(2, 'C:')], RULES, 'Song.m2', reader, controller.signal);
        expect(reader.calls).toHaveLength(1);
        expect(result).toEqual({ files: [], problems: [] });
    });

    it('does not report a problem for a read that the signal ended', async () => {
        const controller = new AbortController();
        const reader: RelativeReader = { async read() { controller.abort(); return { kind: 'unreadable' }; } };
        const result = await resolveCompanions([needed(0, 'A')], RULES, 'S.m2', reader, controller.signal);
        expect(result.problems).toEqual([]);
    });
});

describe('fetchUserRhythmRom', () => {
    it('asks for the ROM by its name, next to the song, and reads no more than one byte over its size', async () => {
        const reader = new FakeReader({ [USER_RHYTHM_ROM_NAME]: { kind: 'found', bytes: new Uint8Array(RHYTHM_ROM_SIZE).fill(3) } });
        const rom = await fetchUserRhythmRom(reader);
        expect(reader.calls).toEqual([{ path: 'ym2608_adpcm_rom.bin', limit: RHYTHM_ROM_SIZE + 1, onLarge: 'prefix' }]);
        expect(rom?.length).toBe(RHYTHM_ROM_SIZE);
    });

    it('gives nothing when there is no ROM, or it could not be had', async () => {
        for (const answer of [{ kind: 'missing' }, { kind: 'unreadable' }, { kind: 'shared' }, { kind: 'tooLarge' }] as RelativeAnswer[]) {
            expect(await fetchUserRhythmRom(new FakeReader({}, answer)), answer.kind).toBeNull();
        }
    });

    it('gives what was read of a ROM that is not 8192 bytes, so that the screen says why it is not used', async () => {
        const wrong = new Uint8Array(RHYTHM_ROM_SIZE + 1).fill(1);
        expect((await fetchUserRhythmRom(new FakeReader({ [USER_RHYTHM_ROM_NAME]: { kind: 'found', bytes: wrong } })))?.length).toBe(RHYTHM_ROM_SIZE + 1);
        expect((await fetchUserRhythmRom(new FakeReader({ [USER_RHYTHM_ROM_NAME]: { kind: 'found', bytes: new Uint8Array(100).fill(1) } })))?.length).toBe(100);
    });
});
