/* The FM voice files as the registry sees them: a view with no engine at all. A voice file has no song and nothing is played, so there are no channels, no frames and no
   environment (the player is never made); what it has is a file the screen reads (`voiceFile`: FmVoiceFileViewer.tsx), the same way the `.syx` banks reach the voice viewer. */

import type { FmFrameView, FmEngineView } from './fmView';
import type { VoiceFileFormat } from './voiceFileSniff';

const NO_FRAME: FmFrameView = { channels: {}, tones: {}, tempo: null, loopCount: 0, rhythmUsed: false };

const NAMES: Record<VoiceFileFormat, { name: string; chips: string[] }> = {
    opm: { name: 'VOPM (.opm)', chips: ['YM2151'] },
    tfi: { name: 'TFM Music Maker (.tfi)', chips: ['YM2612'] },
    dmp: { name: 'DefleMask (.dmp)', chips: ['YM2612', 'YM2151'] },
    y12: { name: 'Gens KMod (.y12)', chips: ['YM2612'] },
};

function createVoiceFileView(format: VoiceFileFormat): FmEngineView {
    return {
        id: `voice-${format}`,
        name: NAMES[format].name,
        chips: NAMES[format].chips,
        voiceFile: { format },
        channels: [],
        features: { mute: false, seek: false, loops: false, rhythmRom: false },
        createEnvironment: () => {
            throw new Error('a voice file is not played');
        },
        shippedRhythmRom: async () => null,
        decode: () => NO_FRAME,
        maskFor: () => ({ opna: 0, ppz8: 0 }),
        songText: () => ({ title: '', composer: '', arranger: '', memo: [] }),
        songTones: () => [],
        channelsUsingTone: () => [],
    };
}

/** One view of each format: a constant of the module, as the registry wants (a new one would be a new engine). */
export const voiceFileViews: Readonly<Record<VoiceFileFormat, FmEngineView>> = {
    opm: createVoiceFileView('opm'),
    tfi: createVoiceFileView('tfi'),
    dmp: createVoiceFileView('dmp'),
    y12: createVoiceFileView('y12'),
};
