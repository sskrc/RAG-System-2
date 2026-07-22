type Nullable<T> = T | null | undefined
export declare interface KtList<E> /* extends Collection<E> */ {
    asJsReadonlyArrayView(): ReadonlyArray<E>;
    readonly __doNotUseOrImplementIt: {
        readonly "kotlin.collections.KtList": unique symbol;
    };
}
export declare const KtList: {
    getInstance(): {
        fromJsArray<E>(array: ReadonlyArray<E>): KtList<E>;
    };
};
export declare function parseVsqx(file: File, params: ImportParams): Promise<ProjectContainer>;
export declare function parseVpr(file: File, params: ImportParams): Promise<ProjectContainer>;
export declare function parseUst(files: Array<File>, params: ImportParams): Promise<ProjectContainer>;
export declare function parseUstx(file: File, params: ImportParams): Promise<ProjectContainer>;
export declare function parseCcs(file: File, params: ImportParams): Promise<ProjectContainer>;
export declare function parseSvp(file: File, params: ImportParams): Promise<ProjectContainer>;
export declare function parseS5p(file: File, params: ImportParams): Promise<ProjectContainer>;
export declare function parseMusicXml(file: File, params: ImportParams): Promise<ProjectContainer>;
export declare function parseDv(file: File, params: ImportParams): Promise<ProjectContainer>;
export declare function parseVsq(file: File, params: ImportParams): Promise<ProjectContainer>;
export declare function parseVocaloidMid(file: File, params: ImportParams): Promise<ProjectContainer>;
export declare function parseStandardMid(file: File, params: ImportParams): Promise<ProjectContainer>;
export declare function parsePpsf(file: File, params: ImportParams): Promise<ProjectContainer>;
export declare function parseTssln(file: File, params: ImportParams): Promise<ProjectContainer>;
export declare function parseUfData(file: File, params: ImportParams): Promise<ProjectContainer>;
export declare function generateVsqx(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
export declare function generateVpr(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
export declare function generateUstZip(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
export declare function generateUstx(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
export declare function generateCcs(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
export declare function generateSvp(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
export declare function generateS5p(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
export declare function generateMusicXmlZip(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
export declare function generateDv(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
export declare function generateVsq(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
export declare function generateVocaloidMid(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
export declare function generateStandardMid(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
export declare function generateTssln(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
export declare function generateUfData(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
export declare function projectToUfData(project: ProjectContainer): string;
export declare function ufDataToProject(documentJson: string): ProjectContainer;
export declare function convertJapaneseLyrics(project: ProjectContainer, fromType: JapaneseLyricsType, targetType: JapaneseLyricsType, convertVowelConnections: boolean): ProjectContainer;
export declare function analyzeJapaneseLyricsType(project: ProjectContainer): JapaneseLyricsType;
export declare class CannotReadFileException extends Error {
    constructor();
}
export declare class EmptyProjectException extends Error {
    constructor();
}
export declare abstract class IllegalFileException extends Error {
    protected constructor(message: string);
}
export declare namespace IllegalFileException {
    class UnknownVsqVersion extends IllegalFileException {
        constructor();
    }
    class XmlRootNotFound extends IllegalFileException {
        constructor();
    }
    class XmlElementNotFound extends IllegalFileException {
        constructor(name: string);
    }
    class XmlElementValueIllegal extends IllegalFileException {
        constructor(name: string);
    }
    class XmlElementAttributeValueIllegal extends IllegalFileException {
        constructor(attribute: string, elementName: string);
    }
    class IllegalMidiFile extends IllegalFileException {
        constructor();
    }
    class IllegalTsslnFile extends IllegalFileException {
        constructor();
    }
}
export declare class IllegalNotePositionException extends Error {
    constructor(note: any/* Note */, trackIndex: number);
}
export declare class NotesOverlappingException extends Error {
    constructor();
}
export declare class UnsupportedFileFormatError /* extends Exception */ {
    constructor();
}
export declare class UnsupportedLegacyPpsfError extends UnsupportedFileFormatError {
    constructor();
}
export declare class ValueTooLargeException extends Error {
    constructor(value: string, maxValue: string);
}
export declare class ConversionParams {
    constructor(convertPitch?: boolean);
    get convertPitch(): boolean;
    copy(convertPitch?: boolean): ConversionParams;
    toString(): string;
    hashCode(): number;
    equals(other: Nullable<any>): boolean;
}
export declare abstract class ExportNotification {
    protected constructor();
    static get PhonemeResetRequiredVSQ(): {
    } & ExportNotification;
    static get PhonemeResetRequiredV4(): {
    } & ExportNotification;
    static get PhonemeResetRequiredV5(): {
    } & ExportNotification;
    static get TimeSignatureIgnored(): {
    } & ExportNotification;
    static get PitchDataExported(): {
    } & ExportNotification;
    static get DataOverLengthLimitIgnored(): {
    } & ExportNotification;
}
export declare class ExportResult {
    constructor(blob: Blob, fileName: string, notifications: KtList<ExportNotification>);
    get blob(): Blob;
    get fileName(): string;
    get notifications(): KtList<ExportNotification>;
}
export declare class ImportParams {
    constructor(simpleImport?: boolean, multipleMode?: boolean, defaultLyric?: string);
    get simpleImport(): boolean;
    get multipleMode(): boolean;
    get defaultLyric(): string;
    copy(simpleImport?: boolean, multipleMode?: boolean, defaultLyric?: string): ImportParams;
    toString(): string;
    hashCode(): number;
    equals(other: Nullable<any>): boolean;
    static get Companion(): {
    };
}
export declare abstract class JapaneseLyricsType {
    private constructor();
    static get Unknown(): JapaneseLyricsType & {
        get name(): "Unknown";
        get ordinal(): 0;
    };
    static get RomajiCv(): JapaneseLyricsType & {
        get name(): "RomajiCv";
        get ordinal(): 1;
    };
    static get RomajiVcv(): JapaneseLyricsType & {
        get name(): "RomajiVcv";
        get ordinal(): 2;
    };
    static get KanaCv(): JapaneseLyricsType & {
        get name(): "KanaCv";
        get ordinal(): 3;
    };
    static get KanaVcv(): JapaneseLyricsType & {
        get name(): "KanaVcv";
        get ordinal(): 4;
    };
    get name(): "Unknown" | "RomajiCv" | "RomajiVcv" | "KanaCv" | "KanaVcv";
    get ordinal(): 0 | 1 | 2 | 3 | 4;
    get isRomaji(): boolean;
    get isCV(): boolean;
    findBestConversionTargetIn(outputFormat: any/* Format */): Nullable<JapaneseLyricsType>;
    static values(): Array<JapaneseLyricsType>;
    static valueOf(value: string): JapaneseLyricsType;
}
export declare class ProjectContainer {
    private constructor();
}