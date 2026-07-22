// Type declarations for utaformatix-core.mjs
declare module '*.mjs' {
    import type { UfDataDocument } from './UtaformatixProcessor';

    // Import/Export params and containers
    export class ImportParams {
        simpleImport: boolean;
        multipleMode: boolean;
        defaultLyric: string;
        constructor(simpleImport: boolean, multipleMode: boolean, defaultLyric: string);
    }
    export class ConversionParams {
        convertPitch: boolean;
        constructor(convertPitch: boolean);
    }
    export class ProjectContainer {
        formatVersion: number;
        project: UfDataDocument['project'];
        constructor(formatVersion: number, project: UfDataDocument['project']);
    }
    export class ExportResult {
        blob: Blob;
        fileName: string;
        constructor(blob: Blob, fileName: string);
    }

    // Parser functions
    export function parseStandardMid(file: File, params: ImportParams): Promise<ProjectContainer>;
    export function parseVsqx(file: File, params: ImportParams): Promise<ProjectContainer>;
    export function parseVpr(file: File, params: ImportParams): Promise<ProjectContainer>;
    export function parseUst(files: File[], params: ImportParams): Promise<ProjectContainer>;
    export function parseUstx(file: File, params: ImportParams): Promise<ProjectContainer>;
    export function parseCcs(file: File, params: ImportParams): Promise<ProjectContainer>;
    export function parseSvp(file: File, params: ImportParams): Promise<ProjectContainer>;
    export function parseS5p(file: File, params: ImportParams): Promise<ProjectContainer>;
    export function parseMusicXml(file: File, params: ImportParams): Promise<ProjectContainer>;
    export function parseDv(file: File, params: ImportParams): Promise<ProjectContainer>;
    export function parseVsq(file: File, params: ImportParams): Promise<ProjectContainer>;
    export function parsePpsf(file: File, params: ImportParams): Promise<ProjectContainer>;
    export function parseTssln(file: File, params: ImportParams): Promise<ProjectContainer>;
    export function parseUfData(file: File, params: ImportParams): Promise<ProjectContainer>;

    // Generator functions
    export function generateStandardMid(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
    export function generateVsqx(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
    export function generateVpr(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
    export function generateUstZip(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
    export function generateUstx(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
    export function generateCcs(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
    export function generateSvp(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
    export function generateS5p(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
    export function generateMusicXmlZip(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
    export function generateDv(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
    export function generateVsq(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
    export function generateTssln(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;
    export function generateUfData(project: ProjectContainer, params: ConversionParams): Promise<ExportResult>;

    // Conversion functions
    export function projectToUfData(project: ProjectContainer): string;
    export function ufDataToProject(ufDataJson: string): ProjectContainer;
}
