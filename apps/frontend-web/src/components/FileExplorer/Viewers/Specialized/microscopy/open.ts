import { isCfb } from '../cfb/cfbReader';
import { fetchHead, openRangeBuffer } from '../../../../../lib/rangeBuffer';
import { openCzi } from './czi';
import { openLif } from './lif';
import { openNd2 } from './nd2';
import { openE2e, openFoct } from './oct';
import { openOib } from './oib';
import { openXisf } from './xisf';
import { MicroscopyError, memorySource, type ByteSource, type MicroFile } from './types';

// Opens the file behind `url` for the extension it has. Files with their own
// pixel offsets (CZI, LIF, ND2, XISF, OCT) are read by byte ranges, a plane
// at a time; an Olympus .oib is a compound file and is read whole.

/** The largest file read whole (OIB, and any file a server will not give by range). */
const WHOLE_FILE_LIMIT = 768 * 1024 * 1024;

async function sourceFor(url: string, signal?: AbortSignal): Promise<ByteSource> {
    try {
        const buffer = await openRangeBuffer(url, { signal });
        return {
            size: buffer.byteLength,
            read: async (start, length) => new Uint8Array(await buffer.slice(start, start + length)),
        };
    } catch (error) {
        if (signal?.aborted) throw error;
        // The server gave no size by range: the file comes whole, or not at all.
        const whole = await fetchHead(url, WHOLE_FILE_LIMIT, { signal });
        if (whole.truncated) throw new MicroscopyError('TOO_LARGE', `over ${WHOLE_FILE_LIMIT} bytes`);
        return memorySource(whole.bytes);
    }
}

export async function openMicroscopy(url: string, filename: string, signal?: AbortSignal): Promise<MicroFile> {
    const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
    if (ext === 'oib') {
        const whole = await fetchHead(url, WHOLE_FILE_LIMIT, { signal });
        if (whole.truncated) throw new MicroscopyError('TOO_LARGE', `over ${WHOLE_FILE_LIMIT} bytes`);
        if (!isCfb(whole.bytes)) throw new MicroscopyError('NOT_FORMAT', 'not an OLE compound file');
        return openOib(whole.bytes);
    }
    const src = await sourceFor(url, signal);
    switch (ext) {
        case 'czi': return openCzi(src);
        case 'lif': return openLif(src);
        case 'nd2': return openNd2(src);
        case 'xisf': return openXisf(src);
        case 'e2e': return openE2e(src);
        case 'fda': case 'fds': return openFoct(src);
        default: throw new MicroscopyError('NOT_FORMAT', ext);
    }
}
