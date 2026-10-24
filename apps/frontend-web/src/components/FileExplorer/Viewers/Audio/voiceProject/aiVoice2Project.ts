import { LineCollector, VoiceProjectError, isRecord, readJson } from './types';
import type { VoiceProject } from './types';

/**
 * A.I.VOICE 2's `.aieprojx`: JSON, `{version, textblocks: [{character, text,
 * imkana, tuning}]}`. A block is a sentence and the character who says it.
 *
 * `imkana` is the reading (kana) the editor keeps, written as a value whose
 * header says `encryption: basic`; it is not sound, and it is neither read
 * nor decoded. `tuning` (sliders, accents, mora) is not reproduced.
 */
export function parseAiVoice2Project(text: string): VoiceProject {
    const root = readJson(text);
    if (!isRecord(root) || !Array.isArray(root.textblocks)) throw new VoiceProjectError('unexpectedShape');
    const lines = new LineCollector();
    for (const block of root.textblocks) {
        if (!isRecord(block)) continue;
        if (!lines.add(block.text, block.character)) break;
    }
    return { app: 'aivoice2', lines: lines.lines, truncated: lines.truncated };
}
