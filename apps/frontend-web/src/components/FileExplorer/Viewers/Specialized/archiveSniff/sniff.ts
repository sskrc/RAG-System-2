/**
 * Registry sniff for the archives that share an extension with other files: `.arc` (SEA ARC, also
 * FreeArc and other uses), `.pak` (Quake's PACK, but Unreal's and many games' pak is not), `.mdf`
 * (an Alcohol 120% image, but also a measurement-data file), `.img` and `.iso` (an optical image,
 * but also any disk image the emulator boots). The head of the file (`PREVIEW_SNIFF_BYTES`, 64 KiB)
 * says whether the server can list it (`common::archive_stream`); what it cannot list is left to the
 * viewer that was there before. An `.img` / `.iso` is also listed when it holds UDF, FAT, exFAT, ext, SquashFS,
 * cramfs, romfs or JFFS2 (a partitioned disk's `.img` is not read: only one that starts with a file system).
 */

export const ARCHIVE_SNIFF_EXTENSIONS = ['arc', 'pak', 'mdf', 'img', 'iso'] as const;

/** Where an ISO 9660 volume descriptor's `CD001` stands (block 16) for each way a sector sits in the file: 2048 bytes of data alone, a raw 2352-byte sector with a 16 or 24-byte head, a 2336-byte one with an 8-byte head. */
const ISO_SIGNATURE_AT = [16 * 2048 + 1, 16 * 2352 + 16 + 1, 16 * 2352 + 24 + 1, 16 * 2336 + 8 + 1] as const;

const matches = (head: Uint8Array, at: number, text: string): boolean => {
    if (head.length < at + text.length) return false;
    for (let i = 0; i < text.length; i++) {
        if (head[at + i] !== text.charCodeAt(i)) return false;
    }
    return true;
};

/** An ISO 9660 volume descriptor (type 0, 1 or 2) at the block where the standard puts the first one. */
const isIso9660 = (head: Uint8Array): boolean => ISO_SIGNATURE_AT.some((at) => matches(head, at, 'CD001') && head[at - 1] <= 2);

/** A SEA ARC member header: `0x1A`, a method of 1 to 9 (or an end mark), a name of printable characters ending in a NUL within 13 bytes. */
const isSeaArc = (head: Uint8Array): boolean => {
    if (head.length < 29 || head[0] !== 0x1a || head[1] < 1 || head[1] > 9) return false;
    let end = -1;
    for (let i = 2; i < 15; i++) {
        if (head[i] === 0) {
            end = i;
            break;
        }
        if (head[i] < 0x20 || head[i] > 0x7e) return false;
    }
    return end > 2;
};

/** A UDF volume: a `BEA01` descriptor where ISO 9660's `CD001` would stand (UDF-only discs have no `CD001`). */
const isUdf = (head: Uint8Array): boolean => ISO_SIGNATURE_AT.some((at) => matches(head, at, 'BEA01'));

const le16 = (head: Uint8Array, at: number): number => head[at] | (head[at + 1] << 8);

/** A FAT or exFAT boot sector: the `55 AA` mark and, for FAT, a plausible BIOS parameter block (so a boot floppy's `.img` is listed too). */
const isFatOrExFat = (head: Uint8Array): boolean => {
    if (head.length < 512 || head[510] !== 0x55 || head[511] !== 0xaa) return false;
    if (matches(head, 3, 'EXFAT   ')) return true;
    const sectorSize = le16(head, 11);
    const perCluster = head[13];
    return (head[0] === 0xeb || head[0] === 0xe9)
        && [512, 1024, 2048, 4096].includes(sectorSize)
        && perCluster > 0 && perCluster <= 128 && (perCluster & (perCluster - 1)) === 0
        && le16(head, 14) >= 1
        && head[16] >= 1 && head[16] <= 4;
};

/** The file systems an `.img` / `.iso` may hold instead of an ISO 9660 volume, by the marks the server's readers go by. */
const isOtherFileSystem = (head: Uint8Array): boolean =>
    // ext2/3/4: the superblock's magic (at 1024 + 56).
    (head.length > 1081 && head[1080] === 0x53 && head[1081] === 0xef)
    || matches(head, 0, 'hsqs')
    || (head.length >= 4 && ((head[0] === 0x45 && head[1] === 0x3d && head[2] === 0xcd && head[3] === 0x28)
        || (head[0] === 0x28 && head[1] === 0xcd && head[2] === 0x3d && head[3] === 0x45)))
    || matches(head, 0, '-rom1fs-')
    || (head.length >= 2 && ((head[0] === 0x85 && head[1] === 0x19) || (head[0] === 0x19 && head[1] === 0x85)));

export const sniffArchive = (head: Uint8Array, filename: string): boolean => {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    switch (ext) {
        case 'arc': return isSeaArc(head);
        case 'pak': return matches(head, 0, 'PACK');
        // `.img` / `.iso` hold any file system; `.mdf` `.nrg` `.cdi` are optical images (ISO 9660 or UDF).
        case 'img':
        case 'iso': return isIso9660(head) || isUdf(head) || isFatOrExFat(head) || isOtherFileSystem(head);
        default: return isIso9660(head) || isUdf(head);
    }
};
