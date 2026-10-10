// @ts-expect-error parse-torrent ships no declarations
import parseTorrent from 'parse-torrent';

/**
 * What a .torrent file says about itself, read without joining anything.
 *
 * Opening the preview only reads the file (parse-torrent decodes the bencode and
 * hashes the info dictionary). WebTorrent, which connects to the trackers the
 * file names and sends them a WebRTC offer, is started by the reader pressing
 * Start Download (TorrentPreview.tsx, SD-81 in security-review-2026-10-10.md).
 */
export interface TorrentSummary {
    name: string;
    infoHash: string;
    length: number;
    files: { name: string; length: number }[];
    /** The trackers it would connect to, as written in the file. */
    announce: string[];
}

interface ParsedTorrent {
    name?: unknown;
    infoHash?: unknown;
    length?: unknown;
    files?: unknown;
    announce?: unknown;
}

const asString = (value: unknown): string => (typeof value === 'string' ? value : '');
const asNumber = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** Rejects when the bytes are not a .torrent. A magnet link or an info hash in text is not one either. */
export const summarizeTorrent = async (bytes: Uint8Array): Promise<TorrentSummary> => {
    const parsed = (await parseTorrent(bytes)) as ParsedTorrent;
    const files = Array.isArray(parsed.files) ? parsed.files : [];
    return {
        name: asString(parsed.name),
        infoHash: asString(parsed.infoHash),
        length: asNumber(parsed.length),
        files: files.map((file: { name?: unknown; length?: unknown }) => ({
            name: asString(file?.name),
            length: asNumber(file?.length),
        })),
        announce: Array.isArray(parsed.announce) ? parsed.announce.filter((url): url is string => typeof url === 'string') : [],
    };
};
