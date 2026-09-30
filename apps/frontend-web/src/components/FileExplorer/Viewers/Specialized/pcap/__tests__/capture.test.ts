import { describe, expect, it } from 'vitest';
import { CaptureError, detectCapture, packetData, packetLinktype, parseCapture, relTime, ticksToTime } from '../capture';
import { ascii, cat, dnsFrame, epb, idb, ngOption, ngWriters, obsoletePb, pcapFile, shb, spb, tcpFrame, unknownBlock } from './build';

describe('classic pcap', () => {
    it('reads a little-endian microsecond capture', () => {
        const f = pcapFile([{ data: dnsFrame(), sec: 1700000000, frac: 250000 }, { data: tcpFrame(0x02), sec: 1700000001, frac: 500000 }]);
        const cap = parseCapture(f);
        expect(cap.format).toBe('pcap');
        expect(cap.bigEndian).toBe(false);
        expect(cap.nanosecond).toBe(false);
        expect(cap.count).toBe(2);
        expect(cap.interfaces[0].linktype).toBe(1);
        expect(cap.interfaces[0].snaplen).toBe(65535);
        expect(cap.tsSec[0]).toBe(1700000000);
        expect(cap.tsNs[0]).toBe(250_000_000);
        expect(relTime(cap, 1)).toBeCloseTo(1.25, 9);
        expect(packetData(cap, f, 0)).toEqual(dnsFrame());
        expect(cap.truncated).toBeNull();
    });

    it('reads a big-endian capture', () => {
        const f = pcapFile([{ data: dnsFrame() }], { big: true, linktype: 1 });
        const cap = parseCapture(f);
        expect(cap.bigEndian).toBe(true);
        expect(cap.count).toBe(1);
        expect(packetData(cap, f, 0)).toEqual(dnsFrame());
    });

    it('reads the nanosecond variant in both byte orders', () => {
        for (const big of [false, true]) {
            const f = pcapFile([{ data: dnsFrame(), sec: 10, frac: 123456789 }, { data: dnsFrame(), sec: 10, frac: 123456790 }], { ns: true, big });
            const cap = parseCapture(f);
            expect(cap.nanosecond).toBe(true);
            expect(cap.tsNs[0]).toBe(123456789);
            expect(relTime(cap, 1)).toBeCloseTo(1e-9, 12);
        }
    });

    it('keeps the linktype and snaplen from the header', () => {
        const cap = parseCapture(pcapFile([], { linktype: 113, snaplen: 262144 }));
        expect(cap.interfaces[0].linktype).toBe(113);
        expect(cap.interfaces[0].snaplen).toBe(262144);
        expect(cap.count).toBe(0);
    });

    it('stops at a record cut short and says so', () => {
        const f = pcapFile([{ data: dnsFrame() }, { data: dnsFrame() }]);
        const cap = parseCapture(f.subarray(0, f.length - 10));
        expect(cap.truncated).toBe('cut');
        expect(cap.count).toBe(2);
        expect(cap.caplen[1]).toBe(dnsFrame().length - 10);
    });

    it('caps the packet count', () => {
        const f = pcapFile(Array.from({ length: 20 }, () => ({ data: dnsFrame() })));
        const cap = parseCapture(f, 5);
        expect(cap.count).toBe(5);
        expect(cap.truncated).toBe('limit');
    });
});

describe('format detection', () => {
    it('rejects a file that is not a capture', () => {
        expect(detectCapture(ascii('CAP file from some other program'))).toBeNull();
        expect(() => parseCapture(ascii('Hello world, not a capture'))).toThrow(CaptureError);
        try { parseCapture(ascii('Hello')); } catch (e) { expect((e as CaptureError).code).toBe('NOT_CAPTURE'); }
    });
    it('reports an empty file', () => {
        try { parseCapture(new Uint8Array()); } catch (e) { expect((e as CaptureError).code).toBe('EMPTY'); }
    });
});

describe('pcapng', () => {
    for (const big of [false, true]) {
        it(`reads SHB / IDB / EPB / SPB / PB (${big ? 'big' : 'little'} endian)`, () => {
            const f = cat(
                shb(big, [[2, ascii('Test HW')], [3, ascii('Linux')], [4, ascii('unit test')], [1, ascii('section note')]]),
                idb(big, 1, [[2, ascii('eth0')], [9, Uint8Array.of(9)]]), // ns resolution
                idb(big, 101, [[2, ascii('tun0')]]), // default µs
                unknownBlock(big),
                epb(big, 0, 0x17a2_4b1b, 0x2c3f_9a15, dnsFrame(), [[1, ascii('first packet')]]),
                epb(big, 1, 0, 1_500_000, dnsFrame().subarray(14)),
                spb(big, dnsFrame()),
                obsoletePb(big, 0, 0, 5, tcpFrame(0x12)),
            );
            const cap = parseCapture(f);
            expect(cap.format).toBe('pcapng');
            expect(cap.bigEndian).toBe(big);
            expect(cap.sections[0]).toMatchObject({ hardware: 'Test HW', os: 'Linux', application: 'unit test', comments: ['section note'] });
            expect(cap.interfaces.map(i => i.name)).toEqual(['eth0', 'tun0']);
            expect(cap.interfaces[0].tsresol).toEqual({ base: 10, exp: 9 });
            expect(cap.count).toBe(4);
            expect(cap.skippedBlocks).toBe(1);
            expect(packetLinktype(cap, 0)).toBe(1);
            expect(packetLinktype(cap, 1)).toBe(101);
            expect(packetData(cap, f, 0)).toEqual(dnsFrame());
            expect(packetData(cap, f, 1)).toEqual(dnsFrame().subarray(14));
            expect(packetData(cap, f, 2)).toEqual(dnsFrame());
            expect(packetData(cap, f, 3)).toEqual(tcpFrame(0x12));
            // ns ticks: 0x17a24b1b2c3f9a15 = 1703006189178034709 ns (past 2^53)
            const ticks = (0x17a24b1bn << 32n) | 0x2c3f9a15n;
            expect(cap.tsSec[0]).toBe(Number(ticks / 1_000_000_000n));
            expect(cap.tsNs[0]).toBe(Number(ticks % 1_000_000_000n));
            expect(cap.tsSec[1]).toBe(1);
            expect(cap.tsNs[1]).toBe(500_000_000);
            expect(Number.isNaN(cap.tsSec[2])).toBe(true); // SPB has no time
            expect(cap.comments.get(0)).toEqual(['first packet']);
            expect(cap.truncated).toBeNull();
        });
    }

    it('keeps interfaces apart across sections with different byte orders', () => {
        const f = cat(
            shb(false), idb(false, 1), epb(false, 0, 0, 1, dnsFrame()),
            shb(true), idb(true, 113), epb(true, 0, 0, 2, new Uint8Array(20)),
        );
        const cap = parseCapture(f);
        expect(cap.sections.length).toBe(2);
        expect(cap.interfaces.length).toBe(2);
        expect(packetLinktype(cap, 0)).toBe(1);
        expect(packetLinktype(cap, 1)).toBe(113);
        expect(cap.interfaces[1].section).toBe(1);
    });

    it('honours binary timestamp resolution', () => {
        const f = cat(shb(false), idb(false, 1, [[9, Uint8Array.of(0x80 | 10)]]), epb(false, 0, 0, 1024 * 3 + 512, dnsFrame()));
        const cap = parseCapture(f);
        expect(cap.tsSec[0]).toBe(3);
        expect(cap.tsNs[0]).toBe(500_000_000);
    });

    it('stops cleanly at a damaged block', () => {
        const good = cat(shb(false), idb(false, 1), epb(false, 0, 0, 1, dnsFrame()));
        const bad = cat(good, Uint8Array.of(6, 0, 0, 0, 0xff, 0xff, 0, 0));
        const cap = parseCapture(bad);
        expect(cap.count).toBe(1);
        expect(cap.truncated).toBe('cut');
    });

    it('keeps the packets before a block too short for its fields (PA-264)', () => {
        // A 12-byte block is only the header and the trailing length. Reading an
        // EPB's or IDB's fixed fields from it ran past the end of the file (a
        // RangeError that lost the whole capture), or, mid-file, into the next block.
        const w = ngWriters(false);
        const stub = (type: number) => cat(w.w32(type), w.w32(12), w.w32(12));
        const good = cat(shb(false), idb(false, 1), epb(false, 0, 0, 1, dnsFrame()), epb(false, 0, 0, 2, dnsFrame()));
        for (const type of [6, 1, 3, 2]) {
            const atEnd = parseCapture(cat(good, stub(type)));
            expect(atEnd.count).toBe(2);
            expect(atEnd.truncated).toBe('cut');
            const midFile = parseCapture(cat(good, stub(type), epb(false, 0, 0, 3, dnsFrame())));
            expect(midFile.count).toBe(2);
            expect(midFile.truncated).toBe('cut');
        }
    });

    it('option padding is respected', () => {
        const w = ngWriters(false);
        expect(ngOption(w, 1, ascii('abc')).length).toBe(8);
    });
});

describe('ticksToTime', () => {
    it('converts decimal and binary resolutions', () => {
        expect(ticksToTime(0, 1_500_000, 10, 6)).toEqual([1, 500_000_000]);
        expect(ticksToTime(0, 15, 10, 1)).toEqual([1, 500_000_000]);
        expect(ticksToTime(0, 3, 2, 1)).toEqual([1, 500_000_000]);
        const [s, ns] = ticksToTime(0x17a24b1b, 0x2c3f9a15, 10, 9);
        expect(s).toBe(1703006189);
        expect(ns).toBe(Number(((0x17a24b1bn << 32n) | 0x2c3f9a15n) % 1_000_000_000n));
    });
});
