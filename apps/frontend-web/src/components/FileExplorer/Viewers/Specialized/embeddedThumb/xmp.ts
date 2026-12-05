// The few XMP properties the design formats share, read from the packet text
// with patterns (an XMP packet is XML, but only these fields are wanted and
// both of its spellings, element and attribute, occur).

import { indexOfBytes } from './images';
import type { Fact } from './types';

const unescapeXml = (s: string) =>
    s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

const tagValue = (xmp: string, tag: string): string | null => {
    const element = new RegExp(`<${tag}>([^<]+)</${tag}>`).exec(xmp);
    if (element) return unescapeXml(element[1].trim());
    const attribute = new RegExp(`${tag}="([^"]*)"`).exec(xmp);
    if (attribute) return unescapeXml(attribute[1].trim());
    const alt = new RegExp(`<${tag}>\\s*<rdf:Alt>\\s*<rdf:li[^>]*>([^<]*)</rdf:li>`).exec(xmp);
    return alt ? unescapeXml(alt[1].trim()) : null;
};

export function xmpFacts(xmp: string): Fact[] {
    const out: Fact[] = [];
    const add = (id: string, tag: string) => {
        const value = tagValue(xmp, tag);
        if (value) out.push({ id, value });
    };
    add('title', 'dc:title');
    add('application', 'xmp:CreatorTool');
    add('created', 'xmp:CreateDate');
    add('saved', 'xmp:ModifyDate');
    return out;
}

/** Every XMP packet in the bytes (at most `max`), as text. */
export function findXmpPackets(b: Uint8Array, max: number, maxPacket = 4 * 1024 * 1024): string[] {
    const start = Array.from('<?xpacket begin', c => c.charCodeAt(0));
    const end = Array.from('<?xpacket end', c => c.charCodeAt(0));
    const out: string[] = [];
    let from = 0;
    while (out.length < max) {
        const s = indexOfBytes(b, start, from);
        if (s < 0) break;
        const e = indexOfBytes(b, end, s + start.length);
        const stop = e < 0 ? Math.min(b.length, s + maxPacket) : Math.min(e, s + maxPacket);
        out.push(new TextDecoder('utf-8').decode(b.subarray(s, stop)));
        if (e < 0) break;
        from = e + end.length;
    }
    return out;
}
