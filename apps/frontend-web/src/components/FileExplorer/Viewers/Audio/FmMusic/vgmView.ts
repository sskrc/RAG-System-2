/* The register logs (VGM, VGZ, S98, GYM, DRO), as the screen sees them: a list of voices (up to 64: the voices of each chip in the file, the FM chips
   first), and how the engine's state words become a frame of them.

   A log has no tone table and no score: it has the writes a driver made to its chips. So the view has the voices (a key, a note and a meter for each, read from
   the registers the log wrote; fm-music-viewer-f5-2026-11-20.md) and no tones: the tone panel says there is nothing to show. A chip the engine does not play is
   named in the header's note, in the language of the page; the voices of the chips that are played are listed as they sound. The state words are the wrapper's
   (vgmState.ts decodes them). */

import i18n from '../../../../../i18n';
import type { FmBlockState, FmEnvironment } from './fmPlayer';
import type { FmEngineMeta, FmMask, FmSongInfo } from './engine-protocol';
import type { FmChannelFrame, FmChannelSpec, FmEngineView, FmFourOpTone, FmFrameView } from './fmView';
import { meterOf } from './fmMeter';
import { decodeSjis, isUnprintable, MAX_LINE_CHARS, type FmSongText } from './fmSongText';
import { gmeKeyText } from './gmeView';
import { decodeVgmState, VGM_CHIP, VGM_TEXT, VGM_TEXT_LINES_OWN } from './vgmState';

/** The voices the engine lists (wrapper.cpp VOICE_MAX). */
export const VGM_VOICE_SLOTS = 64;

const SPEC = (n: number): FmChannelSpec => ({
    id: `v${n}`,
    label: `CH${n + 1}`,
    group: 'wave',
    muteId: `v${n}`,
    // a song lists the voices it has sounded
    optional: true,
    muteCode: n < 9 ? `Digit${n + 1}` : n === 9 ? 'Digit0' : undefined,
});

export const VGM_CHANNELS: readonly FmChannelSpec[] = Array.from({ length: VGM_VOICE_SLOTS }, (_, n) => SPEC(n));

/** The voice a muteId names (`v3` is 3), or null. */
function voiceOf(muteId: string): number | null {
    const m = /^v(\d{1,2})$/.exec(muteId);
    if (!m) return null;
    const n = Number(m[1]);
    return n < VGM_VOICE_SLOTS ? n : null;
}

/** The engine's mask is two words: the voices 0 to 31 in `opna`, 32 to 63 in `ppz8` (this engine has no PPZ8: the field is its second word). */
export function vgmMaskFor(silenced: ReadonlySet<string>): FmMask {
    let low = 0;
    let high = 0;
    for (const id of silenced) {
        const n = voiceOf(id);
        if (n === null) continue;
        if (n < 32) low |= 1 << n;
        else high |= 1 << (n - 32);
    }
    return { opna: low >>> 0, ppz8: high >>> 0 };
}

/** The rhythm voices of the YM2608 (engine: channels 9 to 14 of the chip: the six drums). */
const isRhythm = (chip: number, channel: number): boolean => chip === VGM_CHIP.YM2608 && channel >= 9 && channel <= 14;

export function decodeVgmFrame(block: FmBlockState, meta: FmEngineMeta): FmFrameView {
    const state = decodeVgmState(block.state, meta.stateLayout);
    const channels: Record<string, FmChannelFrame> = {};
    let rhythmUsed = false;
    state.voices.forEach((voice, n) => {
        if (voice.sounded && isRhythm(voice.chip, voice.channel)) rhythmUsed = true;
        channels[`v${n}`] = {
            active: voice.sounded,
            note: voice.note,
            noteText: gmeKeyText(voice.note, voice.sounded, voice.level, voice.noKey),
            level: meterOf(voice.level),
            tone: voice.tone,
            volume: null,
            gate: null,
            detune: null,
            drums: null,
        };
    });
    return { channels, tones: {}, tempo: null, loopCount: state.loopCount, rhythmUsed };
}

/** A line of the song's text: UTF-8 (a GD3 tag and a UTF-8 S98 tag are), otherwise Shift_JIS (an S98's and a GYM's may be), made fit to show. */
export function vgmLine(bytes: Uint8Array | null | undefined): string {
    if (!bytes || bytes.length === 0) return '';
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.length > 1024 ? bytes.subarray(0, 1024) : bytes);
        return Array.from(text).filter((char) => !isUnprintable(char.codePointAt(0) ?? 0)).join('').slice(0, MAX_LINE_CHARS).trim();
    } catch {
        return decodeSjis(bytes);
    }
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * What the player does not play of this file, in the language of the page: the chips it names (the file uses them and the engine has no emulator for
 * them: their sound is missing) and the other things the engine says (its tokens), for as long as the song is open. Empty: nothing is left out.
 */
export function vgmCaveat(info: FmSongInfo, translate: Translate = (key, options) => i18n.t(key, options)): string {
    const parts: string[] = [];
    const chips = vgmLine(info.text[VGM_TEXT.unsupported]);
    if (chips) parts.push(translate('preview.fmMusic.vgm.notPlayed', { chips: chips.split(';').join(', ') }));
    for (const token of vgmLine(info.text[VGM_TEXT.flags]).split(';')) {
        if (token) parts.push(translate(`preview.fmMusic.vgm.flag.${token}`, { defaultValue: token }));
    }
    return parts.join(' ');
}

/** The song's text: the GD3 or the tags (the English line, else the Japanese one), and the rest as the memo. */
export function vgmSongText(info: FmSongInfo, translate: Translate = (key, options) => i18n.t(key, options)): FmSongText {
    const line = (n: number) => vgmLine(info.text[n]);
    const either = (en: number, jp: number) => line(en) || line(jp);
    const memo: string[] = [];
    const game = either(VGM_TEXT.game, VGM_TEXT.gameJp);
    if (game && line(VGM_TEXT.title)) memo.push(game);
    const system = either(VGM_TEXT.system, VGM_TEXT.systemJp);
    if (system) memo.push(system);
    for (const [en, jp] of [[VGM_TEXT.title, VGM_TEXT.titleJp], [VGM_TEXT.game, VGM_TEXT.gameJp], [VGM_TEXT.author, VGM_TEXT.authorJp]] as const) {
        if (line(en) && line(jp) && line(en) !== line(jp)) memo.push(line(jp));
    }
    for (const n of [VGM_TEXT.date, VGM_TEXT.converter, VGM_TEXT.notes, VGM_TEXT.format, VGM_TEXT.chips]) {
        if (line(n)) memo.push(line(n));
    }
    const caveat = vgmCaveat(info, translate);
    return { title: either(VGM_TEXT.title, VGM_TEXT.titleJp) || game, composer: either(VGM_TEXT.author, VGM_TEXT.authorJp), arranger: '', memo, ...(caveat ? { caveat } : {}) };
}

/** The names of the voices (`YM2612 FM1`, `SN76489 Tone2`), by channel id: the engine's text lines from 16 on. */
export function vgmChannelLabels(info: FmSongInfo): Readonly<Record<string, string>> {
    const labels: Record<string, string> = {};
    for (let n = 0; n < VGM_VOICE_SLOTS; n++) {
        const name = vgmLine(info.text[VGM_TEXT_LINES_OWN + n]).slice(0, 16);
        if (name) labels[`v${n}`] = name;
    }
    return labels;
}

/** The register-log view, given where its environment and its shipped rhythm image come from (the registry gives the real ones; a test gives fakes). */
export function createVgmView(createEnvironment: () => FmEnvironment, shippedRhythmRom: () => Promise<Uint8Array | null> = async () => null): FmEngineView {
    return {
        id: 'vgm',
        name: 'VGM · S98 · GYM · DRO',
        chips: ['YM2612 · YM2151 · YM2413 · OPN · OPNA · OPNB · OPL · OPL3 · SN76489 · AY-3-8910'],
        channels: VGM_CHANNELS,
        // the rhythm: the YM2608's drums play from the image of the bundle, as the PMD engine's
        features: { mute: true, seek: true, loops: true, rhythmRom: true },
        createEnvironment,
        shippedRhythmRom,
        decode: decodeVgmFrame,
        maskFor: vgmMaskFor,
        songText: (info) => vgmSongText(info),
        songTones: (): FmFourOpTone[] => [],
        channelsUsingTone: () => [],
        channelLabels: vgmChannelLabels,
    };
}
