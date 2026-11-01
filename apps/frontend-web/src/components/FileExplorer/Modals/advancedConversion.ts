import type {
    AdvancedCapabilities,
    AdvancedConversion,
    ContainerOption,
    EncoderKind,
    EncoderOption,
    StreamPlan,
} from '../../../types/conversionAdvanced.generated';
import type { RichStream } from '../richMetadata';

/**
 * The conversion dialog's advanced mode, without React
 * (ffmpeg-advanced-conversion-mode-2026-10-23.md): which containers and streams it
 * offers for a source, and the request it sends. The server checks every name
 * and number again; this only keeps the dialog from offering what it would
 * refuse.
 */

export type StreamKindKey = EncoderKind;

const STREAM_KINDS: readonly StreamKindKey[] = ['video', 'audio', 'subtitle'];

/** The containers a source the server reads as `mediaType` can be written to. */
export const containersFor = (capabilities: AdvancedCapabilities, mediaType: string): ContainerOption[] =>
    capabilities.containers.filter((container) => {
        if (mediaType === 'image') return container.video;
        if (mediaType === 'audio') return container.audio && !container.still;
        return true;
    });

/** The kinds of stream the dialog asks about: ones the container holds and the source can have. */
export const streamKindsFor = (container: ContainerOption, mediaType: string): StreamKindKey[] =>
    STREAM_KINDS.filter((kind) => container[kind] && (mediaType !== 'image' || kind === 'video'));

export const encodersOf = (capabilities: AdvancedCapabilities, kind: StreamKindKey): EncoderOption[] =>
    capabilities.encoders.filter((encoder) => encoder.kind === kind);

/** Whether frames of the stream are encoded, so its sizes and rates apply. */
export const encodes = (plan: StreamPlan): boolean => plan.mode === 'keep' || plan.mode === 'encode';

/**
 * The settings the dialog opens with: the first of the preset targets for the
 * source's kind when the server writes it as a container too (the same
 * default as the plain mode), else the first container offered.
 */
export const defaultAdvanced = (
    capabilities: AdvancedCapabilities,
    mediaType: string,
    presetFormats: string[] | undefined,
): AdvancedConversion => {
    const offered = containersFor(capabilities, mediaType);
    const preset = presetFormats?.find((format) => offered.some((container) => container.id === format));
    return {
        container: preset ?? offered[0]?.id ?? '',
        video: { mode: 'keep' },
        audio: { mode: 'keep' },
        subtitle: { mode: 'keep' },
        all_tracks: false,
        exclude_streams: [],
        drop_metadata: false,
    };
};

const VIDEO_SETTINGS = ['crf', 'video_bitrate_kbps', 'width', 'height', 'fps'] as const;
const AUDIO_SETTINGS = ['audio_bitrate_kbps', 'sample_rate', 'channels'] as const;

/**
 * The request as sent: a kind the dialog does not ask about goes as `keep`
 * (the server drops what the container cannot hold), and the sizes and rates
 * of a stream that is copied or dropped are left out.
 */
export const advancedRequest = (value: AdvancedConversion, container: ContainerOption | undefined, mediaType: string): AdvancedConversion => {
    const asked = container ? streamKindsFor(container, mediaType) : [];
    const request: AdvancedConversion = { ...value };
    for (const kind of STREAM_KINDS) {
        if (!asked.includes(kind)) request[kind] = { mode: 'keep' };
    }
    if (container?.video_encoder) request.video = { mode: 'keep' };
    if (!asked.includes('video') || !encodes(request.video)) {
        for (const key of VIDEO_SETTINGS) delete request[key];
    }
    if (!asked.includes('audio') || !encodes(request.audio)) {
        for (const key of AUDIO_SETTINGS) delete request[key];
    }
    return request;
};

/** A number field's value: empty or not a number is "not set". */
export const parseOptionalNumber = (text: string): number | undefined => {
    const trimmed = text.trim();
    if (trimmed === '') return undefined;
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : undefined;
};

/** The source's streams the track list shows (one file selected and described). */
export interface TrackRow {
    index: number;
    kind: StreamKindKey;
    codec: string;
    language: string;
}

export const tracksOf = (streams: RichStream[] | undefined): TrackRow[] =>
    (streams ?? []).flatMap((stream) => {
        const index = typeof stream.index === 'number' ? stream.index : undefined;
        const type = stream.codec_type;
        if (index === undefined || (type !== 'video' && type !== 'audio' && type !== 'subtitle')) return [];
        const language = stream.tags && typeof stream.tags.language === 'string' ? stream.tags.language : '';
        const codec = typeof stream.codec_name === 'string' ? stream.codec_name : '';
        return [{ index, kind: type, codec, language }];
    });

/** The exclusion list with `index` included or left out. */
export const withTrack = (excluded: number[], index: number, included: boolean): number[] =>
    included ? excluded.filter((value) => value !== index) : [...new Set([...excluded, index])].sort((a, b) => a - b);
