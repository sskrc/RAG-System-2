import { AudioPlayer, browserOpen } from '@rag-system/ui-kit/speech/audioPlayer';
import { fetchSpeechEngine, synthesizeSpeech } from './speechApi';
import type { SpeechSource } from '@rag-system/ui-kit/speech/speechSource';

/** The app's one player: it makes its sound with RAG-System's speech route. */
const speechPlayer = new AudioPlayer({ synthesize: synthesizeSpeech, open: browserOpen });

/** RAG-System's speech: its engine and its one player. */
export const ragSpeech: SpeechSource = { fetchEngine: fetchSpeechEngine, player: speechPlayer };
