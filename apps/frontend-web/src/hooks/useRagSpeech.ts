import { ragSpeech } from '../lib/speech/ragSpeech';
import { useSpeech } from '@rag-system/ui-kit/speech/useSpeech';

/** `useSpeech` with RAG-System's own speech (`ragSpeech`), for the screens outside the chat. */
export const useRagSpeech = () => useSpeech(ragSpeech);
