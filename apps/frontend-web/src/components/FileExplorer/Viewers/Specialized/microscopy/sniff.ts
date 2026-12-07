// Which files the microscopy viewer takes among the extensions another format
// uses too: `.lif` is also a Life pattern (text), `.fda` a floppy image and
// `.fds` a fire simulation input or a Famicom disk. The reader's own mark
// decides; the others (czi, nd2, oib, e2e, xisf); `.oif` is read by its first lines are this viewer's alone.

/** `0x70 0 0 0` and, 8 bytes in, `0x2A`: the start of a Leica LIF. */
export function looksLikeLif(head: Uint8Array): boolean {
    return head.length >= 13 && head[0] === 0x70 && head[1] === 0 && head[2] === 0 && head[3] === 0 && head[8] === 0x2a;
}

/** `FOCT` then a 3 letter kind: the start of a Topcon FDA / FDS. */
export function looksLikeFoct(head: Uint8Array): boolean {
    return head.length >= 7 && head[0] === 0x46 && head[1] === 0x4f && head[2] === 0x43 && head[3] === 0x54;
}

/** A classic TIFF or BigTIFF header (`.scn` is also a Godot scene, `.bif` a Bayesian-network text). */
function looksLikeTiff(head: Uint8Array): boolean {
    return head.length >= 8 && ((head[0] === 0x49 && head[1] === 0x49 && (head[2] === 42 || head[2] === 43) && head[3] === 0) || (head[0] === 0x4d && head[1] === 0x4d && head[2] === 0 && (head[3] === 42 || head[3] === 43)));
}

/** An Olympus .oif settings text: an ini file (UTF-16 with a byte order mark, as FluoView writes it) with FluoView's own sections. */
function looksLikeOif(head: Uint8Array): boolean {
    const utf16 = head[0] === 0xff && head[1] === 0xfe;
    const text = new TextDecoder(utf16 ? 'utf-16le' : 'utf-8').decode(head.subarray(utf16 ? 2 : 0));
    return text.startsWith('[') && /\[(?:Axis \d+ Parameters Common|Acquisition Parameters Common|Reference Image Parameter|Version Info|2D Display)\]/.test(text);
}

export function sniffMicroscopy(head: Uint8Array, filename: string): boolean {
    const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
    if (ext === 'lif') return looksLikeLif(head);
    if (ext === 'fda' || ext === 'fds') return looksLikeFoct(head);
    if (ext === 'scn' || ext === 'bif') return looksLikeTiff(head);
    if (ext === 'oif') return looksLikeOif(head);
    return true;
}
