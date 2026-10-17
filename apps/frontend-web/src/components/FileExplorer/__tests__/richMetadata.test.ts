import { describe, expect, it } from 'vitest';
import { describeRichMetadata, hasRichMetadata } from '../richMetadata';

/**
 * AR-32: one reading of the rich metadata for the sidebar and the media
 * information sheet. They had their own, with key lists that had drifted
 * apart (the sheet read LensID, the sidebar Lens).
 */
describe('describeRichMetadata', () => {
    it('reads ffprobe output: format tags, streams, rates', () => {
        const facts = describeRichMetadata({
            format: { duration: '125.5', bit_rate: '320000', tags: { TITLE: 'Song', artist: 'Band', album: 'Album' } },
            streams: [
                { codec_type: 'audio', codec_long_name: 'MP3 (MPEG audio layer 3)', sample_rate: '44100', channels: 2, bit_rate: '320000' },
                { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30000/1001', pix_fmt: 'yuv420p' },
            ],
        });
        expect(facts.title).toBe('Song');
        expect(facts.artist).toBe('Band');
        expect(facts.album).toBe('Album');
        expect(facts.durationSeconds).toBe(125.5);
        expect(facts.audioCodec).toBe('MP3 (MPEG audio layer 3)');
        expect(facts.audioBitrate).toBe('320 kbps');
        expect(facts.sampleRate).toBe('44.1 kHz');
        expect(facts.channels).toBe('2 ch');
        expect(facts.videoCodec).toBe('h264');
        expect(facts.frameRate).toBe('29.97 fps');
        expect([facts.width, facts.height]).toEqual([1920, 1080]);
        expect(facts.hasVideoStream).toBe(true);
    });

    it('reads exiftool output at the top level, whatever the case of its keys', () => {
        const facts = describeRichMetadata({
            Make: 'Canon',
            Model: 'Canon EOS R5',
            LensID: 'RF24-70mm F2.8 L IS USM',
            FNumber: '2.8',
            ExposureTime: '1/200',
            iso: '400',
            FocalLength: '50.0',
            ImageWidth: '8192',
            ImageHeight: '5464',
            GPSLatitude: '35.68',
            GPSLongitude: '139.76',
            MIMEType: 'image/jpeg',
        });
        // The model names the make already: not "Canon Canon EOS R5".
        expect(facts.camera).toBe('Canon EOS R5');
        expect(facts.lens).toBe('RF24-70mm F2.8 L IS USM');
        expect(facts.aperture).toBe('f/2.8');
        expect(facts.exposure).toBe('1/200 s');
        expect(facts.iso).toBe('400');
        expect(facts.focalLength).toBe('50.0 mm');
        expect([facts.width, facts.height]).toEqual([8192, 5464]);
        expect(facts.gps).toBe('35.68, 139.76');
        expect(facts.mime).toBe('image/jpeg');
    });

    it('gives a stream no rate of the container when the stream is not there', () => {
        const facts = describeRichMetadata({
            format: { bit_rate: '126000' },
            streams: [{ codec_type: 'audio', codec_name: 'mp3' }],
        });
        expect(facts.audioBitrate).toBe('126 kbps');
        expect(facts.videoBitrate).toBeNull();
    });

    it('shows nothing for empty, zero, n/a and unknown values', () => {
        const facts = describeRichMetadata({ format: { tags: { title: ' ', artist: 'N/A', album: 'unknown', track: '0' } } });
        expect([facts.title, facts.artist, facts.album, facts.track]).toEqual([null, null, null, null]);
        expect(describeRichMetadata(null).title).toBeNull();
    });
});

describe('hasRichMetadata', () => {
    it('asks only for the kinds of file the server extracts from', () => {
        expect(hasRichMetadata('song.MP3')).toBe(true);
        expect(hasRichMetadata('board.zip')).toBe(true);
        expect(hasRichMetadata('notes.txt')).toBe(false);
    });
});
