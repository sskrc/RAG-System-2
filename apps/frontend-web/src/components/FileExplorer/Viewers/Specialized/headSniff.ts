// Which format the head of a file is, for the extensions that another format
// also uses (`.mm` is Objective-C++, `.dbc` Visual FoxPro, `.exp` a linker's
// export file). A row with no sniff takes every file with its extension, so
// these rows ask the head before they do (architecture-review-viewer-sniff-2026-10-18.md).
// Each test says yes only when the format's own mark is there; the few that
// can only rule the other format out (`exp`, `mod`) say so in their comment.
// Self-contained and light: the registry imports it without loading a parser.

const HEAD_TEXT_CHARS = 4096;

const magic = (b: Uint8Array, s: string, at = 0): boolean => {
    if (b.length < at + s.length) return false;
    for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
    return true;
};

const textOf = (head: Uint8Array): string => new TextDecoder().decode(head.subarray(0, HEAD_TEXT_CHARS));

/** The head holds no control byte but tab, line feeds, form feed and escape: it is text, not a binary table. */
const isTextHead = (head: Uint8Array): boolean => {
    const n = Math.min(head.length, HEAD_TEXT_CHARS);
    if (n === 0) return false;
    for (let i = 0; i < n; i++) {
        const c = head[i];
        if (c < 0x20 && c !== 9 && c !== 10 && c !== 12 && c !== 13 && c !== 27) return false;
    }
    return true;
};

const hasNul = (head: Uint8Array): boolean => head.subarray(0, HEAD_TEXT_CHARS).includes(0);

/** FreeMind / Freeplane (`.mm`): `<map version=...`. `#include <map>` in Objective-C++ has no attribute. */
export const looksLikeFreeMind = (head: Uint8Array): boolean => /<map\s+[A-Za-z_:][\w:.-]*\s*=/.test(textOf(head));

/** OpenIOC (`.ioc`): an `<ioc` element or its namespace. STM32CubeMX's `.ioc` is `key=value` text. */
export const looksLikeOpenIoc = (head: Uint8Array): boolean => {
    const text = textOf(head);
    return /<(?:[\w-]+:)?ioc[\s>]/i.test(text) || /openioc\.org|schemas\.mandiant\.com\/20\d\d\/ioc/i.test(text);
};

/** KeePass 1 (`.kdb`): the signature word 0x9AA2D903. */
export const looksLikeKeePass1 = (head: Uint8Array): boolean =>
    head.length >= 4 && head[0] === 0x03 && head[1] === 0xd9 && head[2] === 0xa2 && head[3] === 0x9a;

/** COFF machine types of an object file or an MSVC export file. */
const COFF_MACHINES = [0x014c, 0x8664, 0xaa64, 0x01c4, 0x01c0, 0x0200, 0xa641, 0x01c2, 0x0166, 0x01f0];

/**
 * Melco embroidery (`.exp`, and `.xxx`, which anything may carry). It has no mark of its own:
 * this only rules out a COFF object (MSVC's `.exp`), an `ar` archive and text.
 */
export const looksLikeMelcoEmbroidery = (head: Uint8Array): boolean => {
    if (head.length < 2) return false;
    if (COFF_MACHINES.includes(head[0] | (head[1] << 8)) && head.length >= 20) return false;
    if (magic(head, '!<arch>')) return false;
    return !isTextHead(head);
};

/** A CAN database (`.dbc`): text that opens with `VERSION`, `NS_`, `BU_` or `BO_`. Visual FoxPro's is a binary table. */
export const looksLikeCanDbc = (head: Uint8Array): boolean =>
    isTextHead(head) && /^\uFEFF?\s*(?:VERSION|NS_|BU_|BO_)\b/m.test(textOf(head));

/** NES tiles (`.chr`): not a Borland BGI font (`PK\b\bBGI`). */
export const looksLikeNesChr = (head: Uint8Array): boolean => head.length > 0 && !magic(head, 'PK\x08\x08BGI');

/** MAVLink telemetry (`.tlog`): an 8-byte time, then a packet that starts with 0xFE (v1) or 0xFD (v2). */
export const looksLikeMavlinkLog = (head: Uint8Array): boolean => head.length >= 16 && (head[8] === 0xfe || head[8] === 0xfd);

/** Not a tracker module (`.mod`): `go.mod`, Modula-2 and the like are text. */
export const looksLikeTrackerModule = (head: Uint8Array): boolean => head.length > 0 && !isTextHead(head);

/** G-code (`.nc`): not a NetCDF (`CDF\x01`) or HDF5 file. */
export const looksLikeGCodeText = (head: Uint8Array): boolean =>
    !(magic(head, 'CDF') && head.length > 3 && head[3] <= 5) && !magic(head, '\x89HDF\r\n\x1a\n');

/** HL7 CDA (`.cda`): not a CD Audio shortcut (RIFF `CDDA`). */
export const looksLikeClinicalDocument = (head: Uint8Array): boolean => !(magic(head, 'RIFF') && magic(head, 'CDDA', 8));

/** MagicaVoxel (`.vox`): `VOX `. Dialogic ADPCM audio has no mark. */
export const looksLikeMagicaVoxel = (head: Uint8Array): boolean => magic(head, 'VOX ');

/** A packet capture (`.cap`): a pcap or pcapng header. NetMon and Airodump captures are other formats. */
export const looksLikePacketCapture = (head: Uint8Array): boolean => {
    if (head.length < 4) return false;
    const w = ((head[0] << 24) | (head[1] << 16) | (head[2] << 8) | head[3]) >>> 0;
    return [0xa1b2c3d4, 0xd4c3b2a1, 0xa1b23c4d, 0x4d3cb2a1, 0xa1b2cd34, 0x34cdb2a1, 0x0a0d0d0a].includes(w);
};

/** Protein Data Bank text (`.pdb`): not an MSVC program database or a Palm database (both binary). */
export const looksLikePdbText = (head: Uint8Array): boolean => head.length > 0 && !magic(head, 'Microsoft C/C++') && !hasNul(head);

/** MML music text (`.mml`): not MathML, which is XML. */
export const looksLikeMusicMml = (head: Uint8Array): boolean => !/^\uFEFF?\s*</.test(textOf(head));

/** ChiTuBox resin files (`.ctb`): not an AutoCAD plot style table (`PIAFILEVERSION`). */
export const looksLikeResinCtb = (head: Uint8Array): boolean => head.length > 0 && !magic(head, 'PIAFILEVERSION');

/** TrackVis tractography (`.trk`): `TRACK` and the 1000-byte header. Other track files are text. */
export const looksLikeTrackVis = (head: Uint8Array): boolean => head.length >= 1000 && magic(head, 'TRACK');

/** A zip (`PK\x03\x04`): Keynote's `.key` package. A PEM private key under the same extension is text. */
export const looksLikeZipPackage = (head: Uint8Array): boolean => magic(head, 'PK\x03\x04');

/** PEM text (`.key`): a `-----BEGIN ...-----` line in the head, and no NUL byte (a DER key is binary). */
export const looksLikePemText = (head: Uint8Array): boolean => !hasNul(head) && /-----BEGIN [A-Z0-9 ]+-----/.test(textOf(head));
