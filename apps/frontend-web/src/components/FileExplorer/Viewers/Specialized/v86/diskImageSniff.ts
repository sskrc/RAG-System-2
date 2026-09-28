// Which disk image a file is, from its first sectors.
//
// v86 reads a disk as raw sectors: sector 0 must be the boot sector. The
// virtual-disk extensions it is offered also name container formats (a block
// map in front of the data), and booting one of those ends at SeaBIOS's
// "No bootable device" with nothing to say why
// (virtual-disk-preview-oom-2026-09-24.md). Every container below announces
// itself in its first 512 bytes; anything else is taken as raw.

export type DiskImageFormat =
    | 'raw'
    | 'vmdk'
    | 'vmdk-descriptor'
    | 'vdi'
    | 'qcow'
    | 'vhd-dynamic'
    | 'vhd-differencing'
    | 'vhdx';

/** Enough for every signature here (the furthest is VDI's at 0x40). */
export const DISK_IMAGE_SNIFF_BYTES = 4096;

const ascii = (bytes: Uint8Array, offset: number, text: string): boolean => {
    if (bytes.length < offset + text.length) return false;
    for (let i = 0; i < text.length; i++) {
        if (bytes[offset + i] !== text.charCodeAt(i)) return false;
    }
    return true;
};

const u32be = (bytes: Uint8Array, offset: number): number | null =>
    bytes.length >= offset + 4
        ? ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
        : null;

const u32le = (bytes: Uint8Array, offset: number): number | null =>
    bytes.length >= offset + 4
        ? (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
        : null;

/** VHD footer "disk type" (big-endian, offset 60): 2 fixed, 3 dynamic, 4 differencing. */
const VHD_DIFFERENCING = 4;
const VDI_SIGNATURE = 0xbeda107f;

export const sniffDiskImage = (head: Uint8Array): DiskImageFormat => {
    if (ascii(head, 0, 'vhdxfile')) return 'vhdx';
    // A fixed VHD is raw data with the footer only at the end. A dynamic or
    // differencing one starts with a copy of that footer.
    if (ascii(head, 0, 'conectix')) {
        return u32be(head, 60) === VHD_DIFFERENCING ? 'vhd-differencing' : 'vhd-dynamic';
    }
    // Hosted sparse extent (also stream-optimized) and the older ESX one.
    // A `-flat.vmdk` extent is raw and falls through.
    if (ascii(head, 0, 'KDMV') || ascii(head, 0, 'COWD')) return 'vmdk';
    if (ascii(head, 0, '# Disk DescriptorFile')) return 'vmdk-descriptor';
    // qcow and qcow2 share the magic; the version follows it.
    if (head.length >= 4 && head[0] === 0x51 && head[1] === 0x46 && head[2] === 0x49 && head[3] === 0xfb) return 'qcow';
    if (u32le(head, 0x40) === VDI_SIGNATURE) return 'vdi';
    return 'raw';
};

/** The name a person knows the format by. Format names are not translated. */
export const DISK_IMAGE_FORMAT_LABEL: Record<Exclude<DiskImageFormat, 'raw'>, string> = {
    vmdk: 'VMDK (sparse)',
    'vmdk-descriptor': 'VMDK (descriptor)',
    vdi: 'VDI',
    qcow: 'QCOW / QCOW2',
    'vhd-dynamic': 'VHD (dynamic)',
    'vhd-differencing': 'VHD (differencing)',
    vhdx: 'VHDX',
};
