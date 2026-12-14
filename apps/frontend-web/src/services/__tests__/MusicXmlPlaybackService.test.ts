// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseMidi } from 'midi-file';
import { MusicXmlPlaybackService } from '../MusicXmlPlaybackService';

const score = (notes: string) => `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1"><measure number="1">
    <attributes><divisions>1</divisions></attributes>
    ${notes}
  </measure></part>
</score-partwise>`;

const note = (step: string, duration: string) =>
    `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration></note>`;

const deltas = (buf: ArrayBuffer) => parseMidi(new Uint8Array(buf)).tracks.flat().map(e => e.deltaTime);

describe('MusicXML to MIDI (PA-216)', () => {
    it('writes a note with a huge <duration> without running away', () => {
        // 4.47 million quarter notes x 480 PPQ = 2^31 ticks: midi-file's VLQ
        // writer never ended on that (RangeError after ~2 s and 2.4 GB).
        for (const duration of ['4473925', '1e300']) {
            const t0 = performance.now();
            const midi = MusicXmlPlaybackService.toMidiArrayBuffer(score(note('C', duration) + note('E', '1')));
            expect(performance.now() - t0).toBeLessThan(1000);
            expect(midi.byteLength).toBeLessThan(1000);
            expect(Math.max(...deltas(midi))).toBeLessThanOrEqual(0x0fffffff);
        }
    });

    it('keeps ordinary timing', () => {
        const midi = MusicXmlPlaybackService.toMidiArrayBuffer(score(note('C', '1') + note('D', '2')));
        const notes = parseMidi(new Uint8Array(midi)).tracks
            .flatMap(track => {
                let t = 0;
                return track.map(e => ({ ...e, at: (t += e.deltaTime) }));
            })
            .filter(e => e.type === 'noteOn' || e.type === 'noteOff');
        expect(notes.map(e => [e.type, e.at])).toEqual([
            ['noteOn', 0], ['noteOff', 480], ['noteOn', 480], ['noteOff', 1440],
        ]);
    });

    it('plays a part whose <midi-instrument> names no volume at full volume (the server\'s ABC score)', () => {
        // What music_score/musicxml.rs writes: a channel and a program, no
        // <volume>. The blank volume used to read as 0, every note went out at
        // velocity 1 and the score played in silence.
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Vocal</part-name>
    <score-instrument id="P1-I1"><instrument-name>Vocal Melody</instrument-name></score-instrument>
    <midi-instrument id="P1-I1"><midi-channel>1</midi-channel><midi-program>54</midi-program></midi-instrument>
  </score-part></part-list>
  <part id="P1"><measure number="1">
    <attributes><divisions>1</divisions></attributes>
    ${note('C', '1')}
  </measure></part>
</score-partwise>`;
        const events = parseMidi(new Uint8Array(MusicXmlPlaybackService.toMidiArrayBuffer(xml))).tracks.flat();
        const on = events.find(e => e.type === 'noteOn');
        expect(on && 'velocity' in on ? on.velocity : 0).toBe(127);
        const volume = events.find(e => e.type === 'controller' && e.controllerType === 7);
        expect(volume && 'value' in volume ? volume.value : 0).toBe(127);
        const program = events.find(e => e.type === 'programChange');
        expect(program && 'programNumber' in program ? program.programNumber : -1).toBe(53);
    });

    it('takes the program from the part\'s name when <midi-program> is missing', () => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Violin</part-name>
    <midi-instrument id="P1-I1"><midi-channel>1</midi-channel></midi-instrument>
  </score-part></part-list>
  <part id="P1"><measure number="1">
    <attributes><divisions>1</divisions></attributes>
    ${note('C', '1')}
  </measure></part>
</score-partwise>`;
        const events = parseMidi(new Uint8Array(MusicXmlPlaybackService.toMidiArrayBuffer(xml))).tracks.flat();
        const program = events.find(e => e.type === 'programChange');
        expect(program && 'programNumber' in program ? program.programNumber : -1).toBe(40);
    });
});

describe('chord symbols (score-daw-chord-symbols-2026-12-14.md)', () => {
    // As music_score/musicxml.rs writes them: P1 (Vocal) holds the <harmony>, 2/4 bars of
    // divisions 4 here, a measure rest where nothing is sung.
    const harmony = (step: string, kind: string, extra = '') =>
        `<harmony><root><root-step>${step}</root-step></root><kind text="">${kind}</kind>${extra}</harmony>`;
    const leadSheet = (bars: string[], ins = '') => `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list>
    <score-part id="P1"><part-name>Vocal</part-name>
      <midi-instrument id="P1-I1"><midi-channel>1</midi-channel><midi-program>54</midi-program></midi-instrument></score-part>
    <score-part id="P2"><part-name>Ins</part-name>
      <midi-instrument id="P2-I1"><midi-channel>2</midi-channel><midi-program>1</midi-program></midi-instrument></score-part>
  </part-list>
  <part id="P1">${bars.map((bar, index) => `<measure number="${index + 1}">${index === 0 ? '<attributes><divisions>4</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>' : ''}${bar}</measure>`).join('')}</part>
  <part id="P2">${ins || bars.map((_, index) => `<measure number="${index + 1}">${index === 0 ? '<attributes><divisions>4</divisions></attributes>' : ''}<note><rest measure="yes"/><duration>8</duration></note></measure>`).join('')}</part>
</score-partwise>`;
    const rest = '<note><rest measure="yes"/><duration>8</duration><voice>1</voice></note>';

    /** Each track's name and its notes as [key, start, end] (ticks of 480 a quarter). */
    const tracksOf = (xml: string) => parseMidi(new Uint8Array(MusicXmlPlaybackService.toMidiArrayBuffer(xml))).tracks.map(track => {
        let at = 0;
        const open = new Map<number, number>();
        const notes: [number, number, number][] = [];
        let name = '';
        for (const event of track) {
            at += event.deltaTime;
            if (event.type === 'trackName') name = event.text;
            if (event.type === 'noteOn') open.set(event.noteNumber, at);
            if (event.type === 'noteOff') {
                notes.push([event.noteNumber, open.get(event.noteNumber) ?? -1, at]);
                open.delete(event.noteNumber);
            }
        }
        return { name, notes: notes.sort((a, b) => a[1] - b[1] || a[0] - b[0]), channels: [...new Set(track.flatMap(event => ('channel' in event ? [event.channel] : [])))] };
    });
    const chordsOf = (xml: string) => tracksOf(xml).find(track => track.name === 'Chords');

    it('plays a score of chord symbols and rests alone, on a track of its own, struck at each bar', () => {
        // The transcription of a recording with no singing: "C"z8|"C"z8|... (the Vocal has no notes).
        const chords = chordsOf(leadSheet([harmony('C', 'major') + rest, rest, harmony('A', 'minor') + rest]));
        // Bass C2, then C3 E3 G3; held over the second bar, struck again there; Am from the third.
        expect(chords?.notes).toEqual([
            [36, 0, 960], [48, 0, 960], [52, 0, 960], [55, 0, 960],
            [36, 960, 1920], [48, 960, 1920], [52, 960, 1920], [55, 960, 1920],
            [45, 1920, 2880], [57, 1920, 2880], [60, 1920, 2880], [64, 1920, 2880],
        ]);
        expect(chords?.channels).toEqual([2]);
    });

    it('reads the server\'s qualities: a seventh sus4 by its added degree, a slash bass, a flat root', () => {
        const sus = harmony('G', 'suspended-fourth', '<degree print-object="no"><degree-value>7</degree-value><degree-alter>0</degree-alter><degree-type>add</degree-type></degree>');
        const slash = harmony('C', 'major', '<bass><bass-step>E</bass-step></bass>');
        const flat = '<harmony><root><root-step>B</root-step><root-alter>-1</root-alter></root><kind text="m7">minor-seventh</kind></harmony>';
        const notes = chordsOf(leadSheet([sus + rest, slash + rest, flat + rest]))?.notes ?? [];
        const at = (tick: number) => notes.filter(note => note[1] === tick).map(note => note[0]);
        expect(at(0)).toEqual([43, 55, 60, 62, 65]);
        expect(at(960)).toEqual([40, 48, 52, 55]);
        expect(at(1920)).toEqual([46, 58, 61, 65, 68]);
    });

    it('changes the chord inside a bar and stops at N.C.', () => {
        const half = '<note><rest/><duration>4</duration><voice>1</voice></note>';
        const notes = chordsOf(leadSheet([harmony('C', 'major') + half + harmony('F', 'major') + half, harmony('C', 'none') + rest]))?.notes ?? [];
        expect(notes.map(note => [note[0], note[1], note[2]]).filter(note => note[0] === 36 || note[0] === 41)).toEqual([[36, 0, 480], [41, 480, 960]]);
        expect(notes.every(note => note[2] <= 960)).toBe(true);
    });

    it('plays the melody as before and the chords under it, once though two parts carry them', () => {
        const sung = '<note><pitch><step>E</step><octave>4</octave></pitch><duration>8</duration><voice>1</voice></note>';
        const ins = `<measure number="1"><attributes><divisions>4</divisions></attributes>${harmony('C', 'major')}${rest}</measure>`;
        const tracks = tracksOf(leadSheet([harmony('C', 'major') + sung], ins));
        expect(tracks.find(track => track.name === 'Vocal')?.notes).toEqual([[64, 0, 960]]);
        expect(tracks.find(track => track.name === 'Chords')?.notes).toEqual([[36, 0, 960], [48, 0, 960], [52, 0, 960], [55, 0, 960]]);
    });

    it('leaves a score with no chord symbols as it was', () => {
        const midi = MusicXmlPlaybackService.toMidiArrayBuffer(score(note('C', '1') + note('D', '2')));
        expect(parseMidi(new Uint8Array(midi)).tracks.length).toBe(2);
        expect(() => MusicXmlPlaybackService.toMidiArrayBuffer(leadSheet([rest]))).toThrow('No playable MusicXML notes');
    });
});
