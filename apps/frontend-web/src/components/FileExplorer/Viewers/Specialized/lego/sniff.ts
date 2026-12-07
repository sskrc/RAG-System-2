import { looksLikeLdraw } from './ldraw';

// The extensions the LEGO viewer shares with something else, decided on the head of the file:
// `.io` is also the Io language and Studio's zip, `.mpd` and `.ldr` are other formats' too, and `.lxf`
// is a zip here but other things elsewhere. LDraw is text whose every line begins with a line type
// 0-5; Studio's and LDD's are zip files (`PK\x03\x04`); an LXFML is XML with an `<LXFML` root.

export const LEGO_SHARED_EXTENSIONS = ['ldr', 'mpd', 'io', 'lxf', 'lxfml'];

const isZip = (head: Uint8Array) => head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 3 && head[3] === 4;

export function sniffLego(head: Uint8Array, filename: string): boolean {
    const ext = (filename.split('.').pop() ?? '').toLowerCase();
    switch (ext) {
        case 'ldr': case 'mpd': return looksLikeLdraw(head);
        case 'io': case 'lxf': return isZip(head);
        case 'lxfml': return new TextDecoder('latin1').decode(head.subarray(0, 4096)).includes('<LXFML');
        default: return true;
    }
}
