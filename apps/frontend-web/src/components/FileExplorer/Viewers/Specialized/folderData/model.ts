import type { Doc } from '../devForensic/model';

// What the folder readers hand `FolderDataPreview`: the shared summary, tables and
// notes of the developer / forensic family, and optionally one chart (a
// chromatogram). Labels are i18n keys under `preview.folderData`.

export interface Chart {
    /** i18n key under `preview.folderData.chart`. */
    id: string;
    xUnit: string;
    yUnit: string;
    xs: number[];
    ys: number[];
}

export interface DataDoc extends Doc {
    chart?: Chart;
}

/** A folder that is not the format its name says, or is damaged. `code` is an i18n key under `preview.folderData.err`. */
export class FolderDataError extends Error {
    constructor(readonly code: string) {
        super(code);
        this.name = 'FolderDataError';
    }
}
