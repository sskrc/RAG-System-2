// Which reader opens a volume that is not a NIfTI file, by extension.

import { loadMetaImage } from './metaImage';
import { loadMgh } from './mgh';
import { loadNrrd } from './nrrd';
import type { MedContext, MedVolume } from './rawVolume';

/** The reader for `filename`, or null when it is a NIfTI file (read by the NIfTI path). */
export function medVolumeReader(filename: string): ((ctx: MedContext) => Promise<MedVolume>) | null {
    const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
    if (ext === 'nrrd' || ext === 'nhdr') return loadNrrd;
    if (ext === 'mha' || ext === 'mhd') return loadMetaImage;
    if (ext === 'mgh' || ext === 'mgz') return loadMgh;
    return null;
}
