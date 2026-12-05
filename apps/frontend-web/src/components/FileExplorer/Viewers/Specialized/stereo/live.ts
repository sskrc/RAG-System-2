import { unzipSync } from 'fflate';

// Live Photos (.livp: a zip of a still and a MOV) and Motion Photos (.mvimg: a JPEG with an MP4 behind it).

export interface LivePhoto {
    still: { bytes: Uint8Array; mime: string };
    video: { bytes: Uint8Array; mime: string } | null;
    /** The still is a HEIC/HEIF: the browser may not be able to show it. */
    stillIsHeic: boolean;
}

const MAX_ENTRY = 128 * 1024 * 1024;

export const splitLivp = (b: Uint8Array): LivePhoto => {
    const files = unzipSync(b, { filter: (f) => /\.(heic|heif|jpe?g|png|mov|mp4)$/i.test(f.name) && f.originalSize <= MAX_ENTRY });
    let still: LivePhoto['still'] | null = null;
    let video: LivePhoto['video'] = null;
    let heic = false;
    for (const [name, bytes] of Object.entries(files)) {
        const ext = (name.split('.').pop() ?? '').toLowerCase();
        if (ext === 'mov' || ext === 'mp4') video = { bytes, mime: ext === 'mov' ? 'video/quicktime' : 'video/mp4' };
        else if (ext === 'heic' || ext === 'heif') { still = { bytes, mime: 'image/heic' }; heic = true; }
        else if (!still || heic) { still = { bytes, mime: ext === 'png' ? 'image/png' : 'image/jpeg' }; heic = false; }
    }
    if (!still && !video) throw new Error('no still image or video in the archive');
    return { still: still ?? { bytes: new Uint8Array(0), mime: 'image/jpeg' }, video, stillIsHeic: heic };
};

/** Where the MP4 starts: XMP's MicroVideoOffset counts back from the end of the file; failing that, the first 'ftyp' box. */
const motionVideoStart = (b: Uint8Array): number => {
    const head = new TextDecoder('latin1').decode(b.subarray(0, Math.min(b.length, 256 * 1024)));
    const m = /MicroVideoOffset\s*=\s*["'](\d+)["']/.exec(head) ?? /<GCamera:MicroVideoOffset>(\d+)</.exec(head);
    if (m) {
        const start = b.length - Number(m[1]);
        if (start > 0 && start < b.length) return start;
    }
    for (let i = 8; i + 8 < b.length; i++) {
        if (b[i] === 0x66 && b[i + 1] === 0x74 && b[i + 2] === 0x79 && b[i + 3] === 0x70 && b[i - 4] === 0 && b[i - 3] === 0 && b[i - 2] === 0) return i - 4;
    }
    return -1;
};

export const splitMotionPhoto = (b: Uint8Array): LivePhoto => {
    if (!(b[0] === 0xff && b[1] === 0xd8)) throw new Error('not a JPEG');
    const start = motionVideoStart(b);
    return {
        still: { bytes: start > 0 ? b.subarray(0, start) : b, mime: 'image/jpeg' },
        video: start > 0 ? { bytes: b.subarray(start), mime: 'video/mp4' } : null,
        stillIsHeic: false,
    };
};
