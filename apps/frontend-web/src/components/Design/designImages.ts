/**
 * Pictures of the conversation in a design (design-workspace-2026-11-23.md D9):
 * the model writes `src="chat:<id>"` (or `url(chat:<id>)`) for an image the
 * conversation holds (one it generated, one the user attached), and the canvas
 * puts the picture's bytes in as a `data:` URL before it draws the page. The
 * page itself keeps `chat:<id>`; the frames never fetch anything.
 */

/** In an attribute or a CSS `url()`: where a picture is named. */
const PICTURE_REF = /(src\s*=\s*["']?|url\(\s*["']?)chat:([A-Za-z0-9_-]{1,80})/gi;
/** The most pictures a page has put in: as many as the model is shown of it (`design_view.rs`, whose test holds the two together). */
export const MAX_PICTURES = 60;

/** What the bytes are, from how they start: only pictures are put in. */
export const pictureType = (bytes: Uint8Array): string | null => {
    const starts = (...head: number[]) => head.every((byte, index) => bytes[index] === byte);
    if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png';
    if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
    if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
    if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
    if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 && bytes[8] === 0x61 && bytes[9] === 0x76 && bytes[10] === 0x69) return 'image/avif';
    return null;
};

/** The ids of the pictures the page names, once each. */
export const pictureIdsOf = (html: string): string[] => {
    const ids = new Set<string>();
    for (const match of html.matchAll(PICTURE_REF)) {
        ids.add(match[2]);
        if (ids.size >= MAX_PICTURES) break;
    }
    return [...ids];
};

/** The page with each named picture's `data:` URL in place of `chat:<id>`; a picture that could not be had is left as it was (and draws nothing). */
export const withPictures = (html: string, pictures: ReadonlyMap<string, string>): string => (
    pictures.size === 0 ? html : html.replace(PICTURE_REF, (whole, lead: string, id: string) => {
        const url = pictures.get(id);
        return url ? `${lead}${url}` : whole;
    })
);
