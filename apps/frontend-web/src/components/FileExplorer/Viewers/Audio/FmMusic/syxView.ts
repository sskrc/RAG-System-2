/* The SysEx voices as the registry sees them: an engine that has no song, so no channels and no frames; what it has is a bank (`voiceBank`), and the screen that
   shows it is the voice viewer (FmVoiceViewer.tsx), which plays through the same player as the songs do. The members the song screen would use are empty. */

import type { FmEnvironment } from './fmPlayer';
import type { FmEngineView, FmFrameView } from './fmView';
import type { SyxFamily } from './syxSniff';

const NO_FRAME: FmFrameView = { channels: {}, tones: {}, tempo: null, loopCount: 0, rhythmUsed: false };

const NAMES: Record<SyxFamily, { name: string; chips: string[] }> = {
    dx7: { name: 'DX7', chips: ['DX7 (msfa)'] },
    tx81z: { name: 'TX81Z', chips: ['YM2414'] },
};

/** The view of one machine's voices, given where its environment comes from (the registry gives the real one; a test gives a fake). */
export function createSyxView(family: SyxFamily, createEnvironment: () => FmEnvironment): FmEngineView {
    return {
        id: family === 'dx7' ? 'syx-dx7' : 'syx-tx81z',
        name: NAMES[family].name,
        chips: NAMES[family].chips,
        voiceBank: { family },
        channels: [],
        features: { mute: false, seek: false, loops: false, rhythmRom: false },
        createEnvironment,
        shippedRhythmRom: async () => null,
        decode: () => NO_FRAME,
        maskFor: () => ({ opna: 0, ppz8: 0 }),
        songText: () => ({ title: '', composer: '', arranger: '', memo: [] }),
        songTones: () => [],
        channelsUsingTone: () => [],
    };
}
