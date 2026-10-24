import { parseXml } from '../../Specialized/ic/xmlLite';
import type { XmlNode } from '../../Specialized/ic/xmlLite';
import { VOICE_PROJECT_LIMITS, VoiceProjectError } from './types';

/**
 * A project's XML, read within the limits: the text is at most `maxBytes`
 * long, and the elements nest at most `maxXmlDepth` deep.
 *
 * `parseXml` skips a DOCTYPE and its internal subset and expands only the
 * predefined and numeric references, so a declared entity (an external file,
 * or one that expands into more) stays the literal text it is written as.
 * Nothing is fetched, and nothing grows.
 */
export function parseBoundedXml(text: string): XmlNode {
    if (text.length > VOICE_PROJECT_LIMITS.maxBytes) throw new VoiceProjectError('tooLarge');
    const root = parseXml(text.replace(/^\uFEFF/, ''));
    if (!root.tag) throw new VoiceProjectError('notXml');
    // Walked with a stack of its own: a deep tree must not take the call stack.
    const pending: Array<[XmlNode, number]> = [[root, 1]];
    while (pending.length > 0) {
        const [node, depth] = pending.pop()!;
        if (depth > VOICE_PROJECT_LIMITS.maxXmlDepth) throw new VoiceProjectError('tooDeep');
        for (const child of node.children) pending.push([child, depth + 1]);
    }
    return root;
}
