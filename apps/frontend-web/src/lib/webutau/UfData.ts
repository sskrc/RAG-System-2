export interface UfNote {
    key: number;
    lyric: string;
    tickOn: number;
    tickOff: number;
    phoneme?: string | null;
}

export interface UfPitch {
    ticks: number[];
    values: number[];
    isAbsolute: boolean;
}

export interface UfTempo {
    tickPosition: number;
    bpm: number;
}

export interface UfTimeSignature {
    measurePosition: number;
    numerator: number;
    denominator: number;
}

export interface UfTrack {
    name: string;
    notes: UfNote[];
    pitch?: UfPitch | null;
}

export interface UfProject {
    name: string;
    tracks: UfTrack[];
    timeSignatures: UfTimeSignature[];
    tempos: UfTempo[];
    measurePrefix: number;
}

export interface UfData {
    formatVersion: number;
    project: UfProject;
}
