import { looksLikeNetcdf3 } from './netcdf3';
import { looksLikeQchemOutput } from './qchem';

// Content tests for the extensions the simulation formats share with others:
// `.nc` is also a G-code file and any NetCDF, `.xtc` an XTrackCAD layout
// (text), `.out` any program's output (or a binary).

/** An Amber trajectory: NetCDF-3 whose global attributes say `Conventions = AMBER`. */
const looksLikeAmberNc = (head: Uint8Array): boolean => {
    if (!looksLikeNetcdf3(head)) return false;
    const text = new TextDecoder('latin1').decode(head);
    return /Conventions[\s\S]{0,16}AMBER/.test(text);
};

/** GROMACS compressed trajectory: the big-endian magic 1995 and a plausible atom count. */
const looksLikeXtc = (head: Uint8Array): boolean =>
    head.length >= 8 && head[0] === 0 && head[1] === 0 && head[2] === 0x07 && head[3] === 0xcb && (head[4] & 0x80) === 0;

export const SIM_SNIFF_EXTENSIONS = ['nc', 'xtc', 'out'] as const;

export const sniffMoleculeSim = (head: Uint8Array, filename: string): boolean => {
    const ext = (/\.([^./\\]+)$/.exec(filename)?.[1] ?? '').toLowerCase();
    switch (ext) {
        case 'nc': return looksLikeAmberNc(head);
        case 'xtc': return looksLikeXtc(head);
        case 'out': return looksLikeQchemOutput(head);
        default: return true;
    }
};
