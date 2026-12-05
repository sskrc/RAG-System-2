/** The CAD formats occt-import-js reads, and the extensions that say which. */
export type OcctFormat = 'step' | 'iges' | 'brep';

const BY_EXTENSION: Record<string, OcctFormat | 'fcstd'> = {
    stp: 'step', step: 'step', iges: 'iges', igs: 'iges', brep: 'brep', brp: 'brep', fcstd: 'fcstd',
};

/** How a CAD file is read, from its name; `fcstd` is a zip that holds B-rep shapes. */
export function occtFormatOf(filename: string): OcctFormat | 'fcstd' {
    return BY_EXTENSION[(filename.split('.').pop() ?? '').toLowerCase()] ?? 'step';
}
