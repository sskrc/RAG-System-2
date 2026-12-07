import { ForensicError, type Doc } from './model';
import { isMinidump, isElfCore, parseElfCore, parseMinidump } from './dump';
import { isMsfPdb, parsePdb } from './pdb';
import { parseLinkerMap, sniffLinkerMap } from './linkerMap';
import { isClassFile, parseClassFile } from './classfile';
import { isDex, parseDex } from './dex';
import { isJournal, parseJournal } from './journal';
import { isAsl, parseAsl } from './asl';
import { isPrefetch, parsePrefetch } from './prefetch';
import { isHive, parseHive, parseRegText, sniffRegText } from './hive';
import { isMft, isUsn, parseMft, parseUsn } from './ntfs';
import { isEwf, parseEwf } from './ewf';
import { isJfr, parseJfr } from './jfr';

/** Bytes read at most: a journal or a core file is cut here and its head is read (a note says so). */
export const MAX_FORENSIC_BYTES = 128 * 1024 * 1024;

const VDEX = (b: Uint8Array) => b.length > 8 && b[0] === 0x76 && b[1] === 0x64 && b[2] === 0x65 && b[3] === 0x78;

/** Read the file by what its head says, not by its name (a `.dmp` may be a voice patch, a `.pdb` a molecule: the registry's sniff decides those before this). */
export function openForensic(bytes: Uint8Array, filename: string, truncated: boolean): Doc {
    const name = filename.toLowerCase();
    if (isMinidump(bytes)) return parseMinidump(bytes);
    if (isElfCore(bytes)) return parseElfCore(bytes);
    if (isMsfPdb(bytes)) return parsePdb(bytes);
    if (isClassFile(bytes)) return parseClassFile(bytes);
    if (isDex(bytes) || VDEX(bytes) || /\.(odex|oat)$/.test(name)) return parseDex(bytes, filename);
    if (isJournal(bytes)) return parseJournal(bytes, truncated);
    if (isAsl(bytes)) return parseAsl(bytes);
    if (isPrefetch(bytes)) return parsePrefetch(bytes);
    if (isHive(bytes)) return parseHive(bytes, truncated);
    if (isEwf(bytes)) return parseEwf(bytes, truncated);
    if (isJfr(bytes)) return parseJfr(bytes, truncated);
    if (isMft(bytes)) return parseMft(bytes, truncated);
    if (/(?:^|[.$])(?:usn|j|usnjrnl)$/.test(name) && isUsn(bytes)) return parseUsn(bytes, truncated);
    if (sniffRegText(bytes)) {
        const text = bytes[0] === 0xff && bytes[1] === 0xfe ? new TextDecoder('utf-16le').decode(bytes.subarray(2)) : new TextDecoder().decode(bytes);
        return { ...parseRegText(text), raw: text };
    }
    if (sniffLinkerMap(bytes)) {
        const r = parseLinkerMap(new TextDecoder().decode(bytes));
        return { ...r.doc, raw: r.raw };
    }
    throw new ForensicError('unknown');
}
