import { readBsb } from './bsb';
import { readBufr } from './bufr';
import { readGrib } from './grib';
import { readAprx, readLyrx, readQgs, readQgz, readQlr, readQml } from './layers';
import { readMid, readTab } from './mapinfo';
import { readNetcdf } from './netcdf';
import { readE57, readLas, readPts, readPtx } from './pointCloud';
import type { EarthDoc } from './types';

/** The extension of `filename`, lower case, without the dot. */
const extOf = (filename: string) => filename.toLowerCase().slice(filename.lastIndexOf('.') + 1);

/**
 * Reads one earth-science file by its extension. `truncated` says the bytes are
 * only the first part of a larger file (the readers note it, and a NetCDF slice
 * or a GRIB message past the part fails with a clear message).
 */
export function readEarthSci(filename: string, bytes: Uint8Array, truncated: boolean): EarthDoc {
    switch (extOf(filename)) {
        case 'nc': case 'nc4': case 'cdf': return readNetcdf(bytes, truncated);
        case 'grib': case 'grib2': case 'grb': case 'grb2': return readGrib(bytes, truncated);
        case 'bufr': return readBufr(bytes, truncated);
        case 'las': return readLas(bytes);
        case 'e57': return readE57(bytes);
        case 'pts': return readPts(bytes);
        case 'ptx': return readPtx(bytes);
        case 'tab': return readTab(bytes);
        case 'mid': return readMid(bytes);
        case 'lyrx': return readLyrx(bytes);
        case 'aprx': return readAprx(bytes);
        case 'qgz': return readQgz(bytes);
        case 'qgs': return readQgs(bytes);
        case 'qlr': return readQlr(bytes);
        case 'qml': return readQml(bytes);
        case 'kap': case 'bsb': return readBsb(bytes);
        default: throw new Error(`Unsupported format: .${extOf(filename)}`);
    }
}
