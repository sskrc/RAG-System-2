import { describe, expect, it } from 'vitest';
import type { AdvancedCapabilities, ContainerOption } from '../../../types/conversionAdvanced.generated';
import {
    advancedRequest,
    containersFor,
    defaultAdvanced,
    parseOptionalNumber,
    streamKindsFor,
    tracksOf,
    withTrack,
} from '../Modals/advancedConversion';

const container = (id: string, video: boolean, audio: boolean, subtitle: boolean, extra: Partial<ContainerOption> = {}): ContainerOption => ({
    id,
    label: id.toUpperCase(),
    video,
    audio,
    subtitle,
    still: false,
    ...extra,
});

const capabilities: AdvancedCapabilities = {
    containers: [
        container('mkv', true, true, true),
        container('mp3', false, true, false),
        container('png', true, false, false, { still: true, video_encoder: 'png' }),
        container('srt', false, false, true),
    ],
    encoders: [
        { name: 'libx264', kind: 'video', description: 'H.264', hardware: false },
        { name: 'aac', kind: 'audio', description: 'AAC', hardware: false },
    ],
    limits: {
        min_dimension: 16,
        max_dimension: 8192,
        max_fps: 240,
        max_crf: 63,
        max_video_bitrate_kbps: 500000,
        min_audio_bitrate_kbps: 8,
        max_audio_bitrate_kbps: 1536,
        max_channels: 8,
        sample_rates: [44100, 48000],
        max_excluded_streams: 64,
    },
};

describe('advanced conversion', () => {
    it('offers the containers a source of each kind can be written to', () => {
        const ids = (mediaType: string) => containersFor(capabilities, mediaType).map((option) => option.id);
        expect(ids('video')).toEqual(['mkv', 'mp3', 'png', 'srt']);
        expect(ids('audio')).toEqual(['mkv', 'mp3']);
        expect(ids('image')).toEqual(['mkv', 'png']);
    });

    it('asks about the streams the container holds and the source can have', () => {
        const mkv = capabilities.containers[0];
        expect(streamKindsFor(mkv, 'video')).toEqual(['video', 'audio', 'subtitle']);
        expect(streamKindsFor(mkv, 'image')).toEqual(['video']);
        expect(streamKindsFor(capabilities.containers[1], 'video')).toEqual(['audio']);
    });

    it('opens on the preset default when the server writes it as a container', () => {
        expect(defaultAdvanced(capabilities, 'audio', ['mp3', 'wav']).container).toBe('mp3');
        expect(defaultAdvanced(capabilities, 'video', ['mp4']).container).toBe('mkv');
        expect(defaultAdvanced({ ...capabilities, containers: [] }, 'video', ['mp4']).container).toBe('');
    });

    it('sends only the settings that apply to the streams kept', () => {
        const mkv = capabilities.containers[0];
        const base = defaultAdvanced(capabilities, 'video', undefined);
        const copied = advancedRequest(
            { ...base, video: { mode: 'copy' }, crf: 20, width: 1280, audio: { mode: 'encode', encoder: 'aac' }, audio_bitrate_kbps: 192 },
            mkv,
            'video',
        );
        expect(copied.crf).toBeUndefined();
        expect(copied.width).toBeUndefined();
        expect(copied.audio_bitrate_kbps).toBe(192);
        const mp3 = advancedRequest({ ...base, container: 'mp3', video: { mode: 'encode', encoder: 'libx264' }, crf: 20 }, capabilities.containers[1], 'video');
        expect(mp3.video).toEqual({ mode: 'keep' });
        expect(mp3.crf).toBeUndefined();
        const png = advancedRequest({ ...base, container: 'png', video: { mode: 'copy' }, width: 64 }, capabilities.containers[2], 'video');
        expect(png.video).toEqual({ mode: 'keep' });
        expect(png.width).toBe(64);
    });

    it('reads numbers, the tracks and the exclusions', () => {
        expect(parseOptionalNumber('')).toBeUndefined();
        expect(parseOptionalNumber(' 23 ')).toBe(23);
        expect(parseOptionalNumber('x')).toBeUndefined();
        expect(
            tracksOf([
                { index: 0, codec_type: 'video', codec_name: 'h264' },
                { index: 1, codec_type: 'audio', codec_name: 'aac', tags: { language: 'jpn' } },
                { index: 2, codec_type: 'data' },
                { codec_type: 'audio' },
            ]),
        ).toEqual([
            { index: 0, kind: 'video', codec: 'h264', language: '' },
            { index: 1, kind: 'audio', codec: 'aac', language: 'jpn' },
        ]);
        expect(withTrack([], 3, false)).toEqual([3]);
        expect(withTrack([3, 1], 2, false)).toEqual([1, 2, 3]);
        expect(withTrack([1, 3], 3, true)).toEqual([1]);
    });
});
