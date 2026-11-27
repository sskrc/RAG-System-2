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
