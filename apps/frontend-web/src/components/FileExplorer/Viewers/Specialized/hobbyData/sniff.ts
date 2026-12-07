// `.mmf` is also Yamaha's SMAF phone-ringtone audio, `.cal` a calendar of other tools, `.cp` and `.recipe` are
// names other tools use too: the registry asks this before it takes them.

const head = (bytes: Uint8Array): string => new TextDecoder('latin1').decode(bytes.subarray(0, 4096));

const CP_LINE = /^\s*[0-4]\s+-?[\d.]+(?:[eE][+-]?\d+)?(?:\s+-?[\d.]+(?:[eE][+-]?\d+)?){3}\s*$/;

/** The registry's one test for this viewer family's shared extensions. */
export function looksLikeHobbyData(bytes: Uint8Array, filename: string): boolean {
    const ext = filename.toLowerCase().replace(/^.*\./, '');
    const text = head(bytes);
    if (ext === 'mmf') return /Meal-?Master|^MMMMM|^\s*Title:/im.test(text);
    if (ext === 'cp') {
        const lines = text.split(/\r\n|\r|\n/).filter(l => l.trim() !== '').slice(0, 5);
        return lines.length > 0 && lines.every(l => CP_LINE.test(l));
    }
    if (ext === 'cal') return /^\s*BEGIN:VCALENDAR\b/im.test(text);
    if (ext === 'recipe') return /^\s*[{[]/.test(text) && /"@type"\s*:\s*(\[[^\]]*)?"Recipe"/.test(text);
    return true;
}
