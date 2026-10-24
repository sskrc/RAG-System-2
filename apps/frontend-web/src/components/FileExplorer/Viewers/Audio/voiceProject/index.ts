import { parseAiVoice2Project } from './aiVoice2Project';
import { parseAiVoiceProject } from './aiVoiceProject';
import { parseCevioProject } from './cevioProject';
import { parseVoicevoxProject } from './voicevoxProject';
import type { VoiceProject } from './types';

export { looksLikeCevioTalk } from './cevioProject';
export { VOICE_PROJECT_LIMITS, VoiceProjectError } from './types';
export type { VoiceLine, VoiceProject, VoiceProjectApp, VoiceProjectErrorCode } from './types';

/**
 * The project a file holds, by its extension; `null` for one that is not a
 * voice project's (the preview then says so). A file that is too large, too
 * deep or of another shape throws `VoiceProjectError`.
 */
export function parseVoiceProject(filename: string, text: string): VoiceProject | null {
    const extension = filename.toLowerCase().split('.').pop();
    switch (extension) {
        case 'aieproj':
            return parseAiVoiceProject(text);
        case 'aieprojx':
            return parseAiVoice2Project(text);
        case 'vvproj':
            return parseVoicevoxProject(text, 'voicevox');
        case 'aisp':
            return parseVoicevoxProject(text, 'aivisspeech');
        case 'ccs':
        case 'ccst':
            return parseCevioProject(text);
        default:
            return null;
    }
}
