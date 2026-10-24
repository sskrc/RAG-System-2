import { describe, expect, it } from 'vitest';
import { looksLikeCevioTalk, parseVoiceProject, VOICE_PROJECT_LIMITS, VoiceProjectError } from '..';

// The files below have the shape of real ones (an A.I.VOICE project and an
// A.I.VOICE 2 project, saved by the editors), cut to what the parsers read.
const AIEPROJ = `\uFEFF<?xml version="1.0" encoding="utf-8"?><ProjectSettings xmlns:xsd="http://www.w3.org/2001/XMLSchema"><VoicePreset><VoicePresetFilePath><IsSpecialFolderEnabled>true</IsSpecialFolderEnabled><SpecialFolder>Personal</SpecialFolder><PartialPath>A.I.VOICE Editor\\VoicePresets\\user.vpc</PartialPath></VoicePresetFilePath><PresetName /></VoicePreset><IsNewLineUsedAsDelimiter>true</IsNewLineUsedAsDelimiter><Text>こんにちは
お元気ですか</Text><Kana /><Sentences /></ProjectSettings>`;

const AIEPROJX = JSON.stringify({
    version: '3.0',
    textblocks: [
        { character: '唯世かのん(NV)', text: 'こんにちは', imkana: '{"header":{"contentType":"imkana","encryption":"basic"},"body":"AAAA"}', tuning: { slider: { volume: 1 } } },
        { character: '', text: '二つ目' },
    ],
});

const VVPROJ = JSON.stringify({
    appVersion: '1.0.0',
    talk: {
        audioKeys: ['b', 'a', 'missing'],
        audioItems: {
            a: { text: '二番目', voice: { engineId: 'e', speakerId: 'u', styleId: 1 }, query: { accentPhrases: [] } },
            b: { text: '一番目' },
        },
    },
    song: {},
});

describe('A.I.VOICE (.aieproj)', () => {
    it('reads one sentence per line, with a BOM and the settings left alone', () => {
        const project = parseVoiceProject('a.aieproj', AIEPROJ)!;
        expect(project.app).toBe('aivoice');
        expect(project.lines).toEqual([{ text: 'こんにちは' }, { text: 'お元気ですか' }]);
        expect(project.truncated).toBe(false);
    });

    it('keeps the text whole when lines are not the delimiter, and names the preset', () => {
        const xml = AIEPROJ.replace('<IsNewLineUsedAsDelimiter>true', '<IsNewLineUsedAsDelimiter>false').replace('<PresetName />', '<PresetName>茜</PresetName>');
        expect(parseVoiceProject('a.aieproj', xml)!.lines).toEqual([{ speaker: '茜', text: 'こんにちは\nお元気ですか' }]);
    });

    it('does not follow a path the file names, nor an entity it declares', () => {
        const xml = `<?xml version="1.0"?><!DOCTYPE ProjectSettings [<!ENTITY xxe SYSTEM "file:///etc/passwd"><!ENTITY big "aaaaaaaaaa">]><ProjectSettings><Text>&xxe; &big;</Text><PartialPath>../../etc/passwd</PartialPath></ProjectSettings>`;
        expect(parseVoiceProject('a.aieproj', xml)!.lines).toEqual([{ text: '&xxe; &big;' }]);
    });

    it('refuses a document that is not a project, too deep, or too large', () => {
        const code = (text: string) => {
            try {
                parseVoiceProject('a.aieproj', text);
            } catch (error) {
                return (error as VoiceProjectError).code;
            }
            return undefined;
        };
        expect(code('<Other><Text>x</Text></Other>')).toBe('unexpectedShape');
        expect(code('not xml at all')).toBe('notXml');
        const depth = VOICE_PROJECT_LIMITS.maxXmlDepth + 1;
        expect(code(`<ProjectSettings>${'<a>'.repeat(depth)}${'</a>'.repeat(depth)}</ProjectSettings>`)).toBe('tooDeep');
        expect(code(`<ProjectSettings><Text>${'x'.repeat(VOICE_PROJECT_LIMITS.maxBytes)}</Text></ProjectSettings>`)).toBe('tooLarge');
    });
});

describe('A.I.VOICE 2 (.aieprojx)', () => {
    it('reads the blocks with their characters, and does not read the encrypted reading', () => {
        const project = parseVoiceProject('a.aieprojx', AIEPROJX)!;
        expect(project.app).toBe('aivoice2');
        expect(project.lines).toEqual([{ speaker: '唯世かのん(NV)', text: 'こんにちは' }, { text: '二つ目' }]);
        expect(JSON.stringify(project)).not.toContain('AAAA');
    });

    it('refuses what is not JSON or has no blocks', () => {
        expect(() => parseVoiceProject('a.aieprojx', '{')).toThrow(VoiceProjectError);
        expect(() => parseVoiceProject('a.aieprojx', '{"version":"3.0"}')).toThrow(VoiceProjectError);
        expect(() => parseVoiceProject('a.aieprojx', '[]')).toThrow(VoiceProjectError);
    });

    it('keeps the lines up to the ceiling and says it cut', () => {
        const blocks = Array.from({ length: VOICE_PROJECT_LIMITS.maxLines + 5 }, (_, i) => ({ character: 'a', text: `l${i}` }));
        const project = parseVoiceProject('a.aieprojx', JSON.stringify({ textblocks: blocks }))!;
        expect(project.lines).toHaveLength(VOICE_PROJECT_LIMITS.maxLines);
        expect(project.truncated).toBe(true);
    });

    it('cuts one long sentence', () => {
        const project = parseVoiceProject('a.aieprojx', JSON.stringify({ textblocks: [{ text: 'あ'.repeat(VOICE_PROJECT_LIMITS.maxLineChars + 10) }] }))!;
        expect(project.lines[0].text).toHaveLength(VOICE_PROJECT_LIMITS.maxLineChars);
    });
});

describe('VOICEVOX (.vvproj) and AivisSpeech (.aisp)', () => {
    it('reads the items in the order of the keys, and skips a key with no item', () => {
        for (const [name, app] of [['a.vvproj', 'voicevox'], ['a.aisp', 'aivisspeech']] as const) {
            const project = parseVoiceProject(name, VVPROJ)!;
            expect(project.app).toBe(app);
            expect(project.lines).toEqual([{ text: '一番目' }, { text: '二番目' }]);
        }
    });

    it('does not take an inherited key for an item', () => {
        const json = '{"talk":{"audioKeys":["__proto__","constructor"],"audioItems":{}}}';
        expect(parseVoiceProject('a.vvproj', json)!.lines).toEqual([]);
    });

    it('refuses a project with no talk', () => {
        expect(() => parseVoiceProject('a.vvproj', '{"song":{}}')).toThrow(VoiceProjectError);
    });
});

// The shape LibSasara describes for CeVIO's XML (a talk unit is a `Unit` of
// `Category="TextVocal"`, an audio track names an outside file); no real
// project was at hand.
const CCS_TALK = `<?xml version="1.0" encoding="utf-8"?><Scenario Version="1.0"><Generation><Sequence><Units><Unit Version="1.0" Id="a" Category="TextVocal" CastId="IA" Language="Japanese" Text="こんにちは" Metadata="AAAA"/><Unit Id="b" Category="OuterAudio" FilePath="C:\\secret\\voice.wav"/><Unit Id="c" Category="TextVocal" CastId="IA" Text="二つ目&amp;三つ目"/></Units></Sequence></Generation></Scenario>`;
const CCS_SONG = `<Scenario><Units><Unit Category="SingerSong" CastId="x"><Song><Score/></Song></Unit><Unit Category="TextVocal" Text="talk too"/></Units></Scenario>`;

describe('CeVIO talk (.ccs, .ccst)', () => {
    it('reads the talk units in order, with their casts, and follows no audio track', () => {
        for (const name of ['a.ccs', 'a.ccst']) {
            const project = parseVoiceProject(name, CCS_TALK)!;
            expect(project.app).toBe('cevio');
            expect(project.lines).toEqual([{ speaker: 'IA', text: 'こんにちは' }, { speaker: 'IA', text: '二つ目&三つ目' }]);
        }
        const text = JSON.stringify(parseVoiceProject('a.ccs', CCS_TALK));
        expect(text).not.toContain('secret');
        expect(text).not.toContain('AAAA');
    });

    it('tells a talk project from a song one by its head', () => {
        expect(looksLikeCevioTalk(CCS_TALK)).toBe(true);
        expect(looksLikeCevioTalk(CCS_SONG)).toBe(false);
        expect(looksLikeCevioTalk('<Scenario><Units><Unit Category="SingerSong"/></Units></Scenario>')).toBe(false);
        expect(looksLikeCevioTalk('')).toBe(false);
    });

    it('refuses what is not XML', () => {
        expect(() => parseVoiceProject('a.ccst', 'plain text')).toThrow(VoiceProjectError);
    });
});

describe('the dispatch', () => {
    it('knows its four extensions, whatever their case, and no other', () => {
        expect(parseVoiceProject('A.AIEPROJ', AIEPROJ)).not.toBeNull();
        expect(parseVoiceProject('a.txt', 'x')).toBeNull();
    });
});
