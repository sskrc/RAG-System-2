import { parseBoundedXml } from './boundedXml';
import { LineCollector } from './types';
import type { VoiceProject } from './types';

/**
 * CeVIO's talk projects, `.ccs` (a project) and `.ccst` (a track): plain XML
 * whose talk is `<Unit Category="TextVocal" CastId="…" Text="…">`, in any
 * `Units` of any track (LibSasara's description of the format; not measured
 * on a real project, which this repository has none of).
 *
 * The cast is shown by its id as the file writes it. The tuning (`Metadata`,
 * a coded value nobody has decoded) is not read, and the audio tracks
 * (`Category="OuterAudio"`, whose `FilePath` names a file outside the project)
 * are not followed.
 */
export function parseCevioProject(text: string): VoiceProject {
    const root = parseBoundedXml(text);
    const lines = new LineCollector();
    // Document order, with a stack of our own (the nesting is bounded, but a
    // wide document must not be walked by recursion either).
    const pending = [root];
    while (pending.length > 0) {
        const node = pending.pop()!;
        if (node.tag === 'Unit' && node.attrs.Category === 'TextVocal') {
            if (!lines.add(node.attrs.Text, node.attrs.CastId)) break;
            continue;
        }
        for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]);
    }
    return { app: 'cevio', lines: lines.lines, truncated: lines.truncated };
}

/**
 * Whether the head of a `.ccs` is a talk project rather than a song one: it
 * has a talk unit and no singing unit (a project that has both opens as the
 * song, which has the notes). The head is the file's first 64 KiB, so a
 * talk unit further in is not seen, and the file opens as a song.
 */
export function looksLikeCevioTalk(head: string): boolean {
    return /Category\s*=\s*["']TextVocal["']/.test(head) && !/Category\s*=\s*["']SingerSong["']/.test(head);
}
