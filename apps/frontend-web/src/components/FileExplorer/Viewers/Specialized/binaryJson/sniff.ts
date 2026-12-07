// `.ion` is also the Ion shell's script and a file-description list (DESCRIPT.ION): it is Amazon Ion
// when the head is the binary version marker or the text version marker.

const BVM = [0xe0, 0x01, 0x00, 0xea];

export function sniffIon(head: Uint8Array): boolean {
    if (head.length >= 4 && BVM.every((v, i) => head[i] === v)) return true;
    return /^\s*\$ion_\d+_\d+\b/.test(new TextDecoder('utf-8').decode(head.subarray(0, 64)));
}
