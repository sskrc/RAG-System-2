// `.gb` is both a GenBank flat file and a Game Boy ROM. Kept apart from
// parse.ts so the dispatcher that asks this question does not pull the whole
// sequence parser into its chunk.

/** Bytes 0x104–0x10B of every Game Boy cartridge: the start of the Nintendo logo. */
const GB_LOGO = [0xce, 0xed, 0x66, 0x66, 0xcc, 0x0d, 0x00, 0x0b];

export const looksLikeGameBoyRom = (bytes: Uint8Array): boolean => {
    if (bytes.length >= 0x104 + GB_LOGO.length && GB_LOGO.every((b, i) => bytes[0x104 + i] === b)) {
        return true;
    }
    // A cartridge dump with a damaged header is still a binary, and a GenBank
    // file never contains NUL, so any NUL in the head settles it.
    const head = bytes.subarray(0, 4096);
    return head.includes(0);
};
