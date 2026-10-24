import { LineCollector, VoiceProjectError, isRecord, readJson } from './types';
import type { VoiceProject, VoiceProjectApp } from './types';

/**
 * VOICEVOX's `.vvproj` and AivisSpeech's `.aisp` (AivisSpeech's editor is a
 * fork of VOICEVOX's, and writes the same JSON): `{appVersion, talk:
 * {audioKeys: [...], audioItems: {<key>: {text, voice, query}}}}`. The
 * sentences are the items in `audioKeys` order.
 *
 * A speaker is named by an id (`voice.speakerId`, a UUID) the file gives no
 * name for, so none is shown. `query` (the accent phrases and the tuning) is
 * not reproduced, and neither is the song part of a project.
 */
export function parseVoicevoxProject(text: string, app: Extract<VoiceProjectApp, 'voicevox' | 'aivisspeech'>): VoiceProject {
    const root = readJson(text);
    const talk = isRecord(root) ? root.talk : undefined;
    if (!isRecord(talk) || !isRecord(talk.audioItems)) throw new VoiceProjectError('unexpectedShape');
    const items = talk.audioItems;
    const keys = Array.isArray(talk.audioKeys) ? talk.audioKeys : Object.keys(items);
    const lines = new LineCollector();
    for (const key of keys) {
        if (typeof key !== 'string') continue;
        // Own keys only: a key such as `__proto__` is not an item.
        const item = Object.hasOwn(items, key) ? items[key] : undefined;
        if (isRecord(item) && !lines.add(item.text)) break;
    }
    return { app, lines: lines.lines, truncated: lines.truncated };
}
