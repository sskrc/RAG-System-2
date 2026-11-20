import { AudioPlayer, browserOpen } from './audioPlayer';
import { browserOutput, createPcmStreaming } from './pcmStream';
import { fetchSpeechEngine, openSpeechStream, synthesizeSpeech } from './speechApi';
import type { SpeechSource } from './speechSource';

/**
 * The app's one player: it makes its sound with RAG-System's speech route, played as it arrives where the
 * browser has Web Audio, and made whole (`synthesizeSpeech`) and played from a file where it has not.
 */
const speechPlayer = new AudioPlayer({ synthesize: synthesizeSpeech, open: browserOpen, stream: createPcmStreaming(openSpeechStream, browserOutput) });

/** RAG-System's speech: its engine and its one player. */
export const ragSpeech: SpeechSource = { fetchEngine: fetchSpeechEngine, player: speechPlayer };
