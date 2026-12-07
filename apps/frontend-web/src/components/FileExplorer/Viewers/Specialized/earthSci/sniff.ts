import { looksLikeBsb } from './bsb';
import { isBufr } from './bufr';
import { isGrib } from './grib';
import { looksLikeLyrx, looksLikeQgisQml } from './layers';
import { looksLikeMid, looksLikeTab } from './mapinfo';
import { isNetcdf3 } from './netcdf';
import { isE57, isLas, looksLikePts, looksLikePtx } from './pointCloud';

/**
 * The extensions the earth-science viewer shares with other formats, checked on
 * the first bytes: `.nc` (G-code, Amber, HDF5 NetCDF-4) and `.cdf` (NASA CDF)
 * take the file only for the classic NetCDF magic, `.las` (well-log text) for
 * `LASF`, `.ptx` (Pro Tools) and `.pts` for point text, `.mid` (MIDI) for
 * anything but `MThd`, `.tab` (tab-separated text) for a MapInfo table
 * definition, `.qml` (Qt) for a QGIS style. Other extensions are this viewer's alone.
 */
export function sniffEarthSci(head: Uint8Array, filename: string): boolean {
    const ext = filename.toLowerCase().slice(filename.lastIndexOf('.') + 1);
    switch (ext) {
        case 'nc': case 'nc4': case 'cdf': return isNetcdf3(head);
        case 'las': return isLas(head);
        case 'ptx': return looksLikePtx(head);
        case 'pts': return looksLikePts(head);
        case 'mid': return looksLikeMid(head);
        case 'tab': return looksLikeTab(head);
        case 'qml': return looksLikeQgisQml(head);
        case 'e57': return isE57(head);
        case 'grib': case 'grib2': case 'grb': case 'grb2': return isGrib(head);
        case 'bufr': return isBufr(head);
        case 'kap': case 'bsb': return looksLikeBsb(head);
        case 'lyrx': return looksLikeLyrx(head);
        default: return true;
    }
}
