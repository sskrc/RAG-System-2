// Which files the microscopy viewer takes among the extensions another format
// uses too: `.lif` is also a Life pattern (text), `.fda` a floppy image and
// `.fds` a fire simulation input or a Famicom disk. The reader's own mark
// decides; the others (czi, nd2, oib, e2e, xisf) are this viewer's alone.

/** `0x70 0 0 0` and, 8 bytes in, `0x2A`: the start of a Leica LIF. */
export function looksLikeLif(head: Uint8Array): boolean {
    return head.length >= 13 && head[0] === 0x70 && head[1] === 0 && head[2] === 0 && head[3] === 0 && head[8] === 0x2a;
}

/** `FOCT` then a 3 letter kind: the start of a Topcon FDA / FDS. */
export function looksLikeFoct(head: Uint8Array): boolean {
    return head.length >= 7 && head[0] === 0x46 && head[1] === 0x4f && head[2] === 0x43 && head[3] === 0x54;
}

export function sniffMicroscopy(head: Uint8Array, filename: string): boolean {
    const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
    if (ext === 'lif') return looksLikeLif(head);
    if (ext === 'fda' || ext === 'fds') return looksLikeFoct(head);
    return true;
}
