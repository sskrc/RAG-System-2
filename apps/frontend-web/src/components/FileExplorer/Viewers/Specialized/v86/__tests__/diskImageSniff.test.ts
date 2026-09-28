import { describe, expect, it } from 'vitest';
import { DISK_IMAGE_FORMAT_LABEL, DISK_IMAGE_SNIFF_BYTES, sniffDiskImage } from '../diskImageSniff';

const head = (write: (bytes: Uint8Array, view: DataView) => void, size = DISK_IMAGE_SNIFF_BYTES) => {
    const bytes = new Uint8Array(size);
    write(bytes, new DataView(bytes.buffer));
    return bytes;
};
const text = (bytes: Uint8Array, offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i);
};

/** A VHD footer as it sits at the start of a dynamic / differencing disk. */
const vhdFooter = (diskType: number) => head((bytes, view) => {
    text(bytes, 0, 'conectix');
    text(bytes, 28, 'vpc ');
    view.setUint32(60, diskType, false);
});

describe('sniffDiskImage', () => {
    it('takes a boot sector as raw', () => {
        const mbr = head((bytes) => {
            bytes[0] = 0xeb; bytes[1] = 0x3c; bytes[2] = 0x90;
            bytes[510] = 0x55; bytes[511] = 0xaa;
        });
        expect(sniffDiskImage(mbr)).toBe('raw');
    });

    it('takes an ISO and an empty image as raw', () => {
        const iso = head((bytes) => text(bytes, 1, 'CD001'));
        expect(sniffDiskImage(iso)).toBe('raw');
        expect(sniffDiskImage(new Uint8Array(DISK_IMAGE_SNIFF_BYTES))).toBe('raw');
        expect(sniffDiskImage(new Uint8Array(0))).toBe('raw');
    });

    it('tells dynamic and differencing VHDs from fixed ones', () => {
        // The dev instance's "Windows 98 Second Edition (Czech).vhd" is type 3.
        expect(sniffDiskImage(vhdFooter(3))).toBe('vhd-dynamic');
        expect(sniffDiskImage(vhdFooter(4))).toBe('vhd-differencing');
        // A fixed VHD keeps its footer at the end only; its head is the disk.
        const fixed = head((bytes) => { bytes[510] = 0x55; bytes[511] = 0xaa; });
        expect(sniffDiskImage(fixed)).toBe('raw');
    });

    it('knows VHDX, VMDK, qcow and VDI', () => {
        expect(sniffDiskImage(head((bytes) => text(bytes, 0, 'vhdxfile')))).toBe('vhdx');
        expect(sniffDiskImage(head((bytes) => text(bytes, 0, 'KDMV')))).toBe('vmdk');
        expect(sniffDiskImage(head((bytes) => text(bytes, 0, 'COWD')))).toBe('vmdk');
        expect(sniffDiskImage(head((bytes) => text(bytes, 0, '# Disk DescriptorFile\nversion=1\n')))).toBe('vmdk-descriptor');
        expect(sniffDiskImage(head((bytes, view) => {
            text(bytes, 0, 'QFI');
            bytes[3] = 0xfb;
            view.setUint32(4, 3, false);
        }))).toBe('qcow');
        expect(sniffDiskImage(head((bytes, view) => {
            text(bytes, 0, '<<< Oracle VM VirtualBox Disk Image >>>\n');
            view.setUint32(0x40, 0xbeda107f, true);
        }))).toBe('vdi');
    });

    it('does not read past a short head', () => {
        expect(sniffDiskImage(new Uint8Array([0x63, 0x6f, 0x6e]))).toBe('raw');
        expect(sniffDiskImage(head(() => {}, 0x42))).toBe('raw');
    });

    it('has a label for every format that is not raw', () => {
        for (const label of Object.values(DISK_IMAGE_FORMAT_LABEL)) expect(label).toMatch(/\S/);
    });
});
