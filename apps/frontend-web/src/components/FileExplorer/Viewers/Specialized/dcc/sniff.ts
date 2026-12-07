import { PREVIEW_SNIFF_BYTES } from '../../../utils/previewText';

// The extensions the DCC viewer shares with something else, checked on the
// head of the file: `.abc` is also a score in ABC notation (Alembic starts
// `Ogawa`), `.usd` and `.usdc` are USD's text (`#usda`) or crate (`PXR-USDC`) form, `.ma` and `.mb` and `.hip` and `.sbs` are in use for other
// things (proof scripts, a megabyte count, HIP C++ source, Rockbox skins).

/** The extensions `sniffDcc` decides. */
export const DCC_SHARED_EXTENSIONS = ['abc', 'ma', 'mb', 'hip', 'sbs', 'usd', 'usdc'];

const ascii = (head: Uint8Array, from: number, to: number): string => {
    let s = '';
    for (let i = from; i < Math.min(to, head.length); i++) s += String.fromCharCode(head[i]);
    return s;
};

export function sniffDcc(head: Uint8Array, filename: string): boolean {
    const name = filename.toLowerCase();
    if (name.endsWith('.usd') || name.endsWith('.usdc')) return ascii(head, 0, 5) === '#usda' || ascii(head, 0, 8) === 'PXR-USDC';
    if (name.endsWith('.abc')) return ascii(head, 0, 5) === 'Ogawa';
    if (name.endsWith('.mb')) return /^FOR[48]$/.test(ascii(head, 0, 4));
    if (name.endsWith('.hip')) return ascii(head, 0, 6) === '070707' || ascii(head, 0, 12) === 'MIME-Version';
    if (name.endsWith('.ma')) return /\/\/Maya ASCII|^\s*(requires maya|createNode |fileInfo )/m.test(ascii(head, 0, 600));
    if (name.endsWith('.sbs')) {
        const text = ascii(head, 0, PREVIEW_SNIFF_BYTES);
        return /^\s*(<\?xml[^>]*>\s*)?<package>/.test(text);
    }
    return true;
}
