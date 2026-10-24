import { xKid } from '../../Specialized/ic/xmlLite';
import { parseBoundedXml } from './boundedXml';
import { LineCollector, VoiceProjectError } from './types';
import type { VoiceProject } from './types';

/**
 * A.I.VOICE's `.aieproj`: BOM-led UTF-8 XML whose root is `ProjectSettings`.
 * The sentences are its `<Text>` (one per line while `IsNewLineUsedAsDelimiter`
 * is on), and the preset's name is the speaker when it has one.
 *
 * The rest of the file is settings. `PartialPath` elements name the
 * dictionaries and the voice preset the project was saved with, relative to a
 * Windows special folder; they are not followed, and nothing of the master
 * control (volume, speed, pitch, pauses) is reproduced.
 */
export function parseAiVoiceProject(text: string): VoiceProject {
    const root = parseBoundedXml(text);
    if (root.tag !== 'ProjectSettings') throw new VoiceProjectError('unexpectedShape');
    const speaker = xKid(xKid(root, 'VoicePreset'), 'PresetName')?.text;
    const perLine = xKid(root, 'IsNewLineUsedAsDelimiter')?.text.trim().toLowerCase() !== 'false';
    const body = xKid(root, 'Text')?.text ?? '';
    const lines = new LineCollector();
    for (const sentence of perLine ? body.split(/\r\n?|\n/) : [body]) {
        if (!lines.add(sentence, speaker)) break;
    }
    return { app: 'aivoice', lines: lines.lines, truncated: lines.truncated };
}
