import JSZip from 'jszip';
import {
    parseStandardMid, parseVsqx, parseVpr, parseUst, parseUstx, parseCcs, parseSvp, parseS5p,
    parseMusicXml, parseDv, parseVsq, parsePpsf, parseTssln, parseUfData,
    generateStandardMid, generateVsqx, generateVpr, generateUstZip, generateUstx, generateCcs,
    generateSvp, generateS5p, generateMusicXmlZip, generateDv, generateVsq,
    generateTssln, generateUfData,
    projectToUfData, ufDataToProject,
    ImportParams, ConversionParams, ProjectContainer, ExportResult
} from '../lib/utaformatix-core/utaformatix-core.mjs';
import { UtaformatixProcessor, JapaneseLyricsType } from '../lib/utaformatix-core/UtaformatixProcessor';
import type { ReplacementRule, UfDataDocument } from '../lib/utaformatix-core/UtaformatixProcessor';

export type SupportedFormat = 'mid' | 'vsqx' | 'vpr' | 'ust' | 'ustx' | 'ccs' | 'svp' | 's5p' | 'xml' | 'musicxml' | 'mxl' | 'dv' | 'vsq' | 'ppsf' | 'tssln' | 'ufdata';

export interface ProcessorOptions {
    fillShortRests?: boolean;
    fillShortRestsThreshold?: number; // default 30 ticks (64th note in 480 TPQN)
    chineseConversion?: boolean;
    useDictionary?: Record<string, string>; // for Chinese conversion or general mapping
    lyricsReplacement?: ReplacementRule[];
    lyricsMapping?: Record<string, string>; // for general mapping (lyrics)
    ignorePhonemes?: boolean;

    // New options
    japaneseConversion?: {
        sourceType: JapaneseLyricsType;
        targetType: JapaneseLyricsType;
    };
    phonemeMapping?: string; // Text content of mapping file
}

export class UtaformatixService {
    private static normalizeZipPath(path: string): string {
        return path.replace(/^\/+/, '').replace(/\\/g, '/');
    }

    private static findZipFile(zip: JSZip, path: string) {
        const normalized = this.normalizeZipPath(path);
        return zip.file(normalized) ||
            Object.values(zip.files).find(f => !f.dir && f.name.toLowerCase() === normalized.toLowerCase()) ||
            null;
    }

    private static async findMusicXmlInMxl(zip: JSZip) {
        const container = this.findZipFile(zip, 'META-INF/container.xml');
        if (container) {
            const containerText = await container.async('text');
            const doc = new DOMParser().parseFromString(containerText, 'application/xml');
            const rootFiles = Array.from(doc.getElementsByTagName('rootfile'));
            const rootFile = rootFiles.find(el => el.getAttribute('media-type') === 'application/vnd.recordare.musicxml+xml') ||
                rootFiles.find(el => el.getAttribute('media-type') === 'application/vnd.recordare.musicxml') ||
                rootFiles[0];
            const fullPath = rootFile?.getAttribute('full-path');
            if (fullPath) {
                const scoreFile = this.findZipFile(zip, fullPath);
                if (scoreFile) return scoreFile;
            }
        }

        return Object.values(zip.files).find(f =>
            f.name.toLowerCase().endsWith('.xml') &&
            !f.name.toLowerCase().startsWith('meta-inf/')
        ) || null;
    }

    static async getUfData(file: File): Promise<UfDataDocument> {
        const inputFormat = this.detectFormat(file.name);
        if (!inputFormat) {
            throw new Error(`Unsupported input format: ${file.name}`);
        }
        const project = await this.parseInput(file, inputFormat);
        const ufDataJson = projectToUfData(project);
        return JSON.parse(ufDataJson);
    }

    static async convert(file: File, outputFormat: SupportedFormat, options?: ProcessorOptions): Promise<{ blob: Blob, fileName: string }> {
        const inputFormat = this.detectFormat(file.name);
        if (!inputFormat) {
            throw new Error(`Unsupported input format: ${file.name}`);
        }

        console.log(`Converting ${file.name} (${inputFormat}) to ${outputFormat}`);

        // 1. Parse Input
        const project = await this.parseInput(file, inputFormat);

        // 1.5. Process Data (UfData Manipulation)
        let processedProject = project;

        // Check if we need to process
        const needsProcessing = options && (
            options.fillShortRests ||
            options.chineseConversion ||
            (options.lyricsReplacement && options.lyricsReplacement.length > 0) ||
            options.lyricsMapping ||
            options.ignorePhonemes ||
            options.japaneseConversion ||
            options.phonemeMapping
        );

        if (needsProcessing && options) {
            console.log("Processing UfData with options:", options);
            const ufDataJson = projectToUfData(project);
            let ufData: UfDataDocument = JSON.parse(ufDataJson);

            // Apply processors

            // 1. Phoneme Clearing (Highest priority if we want to reset)
            if (options.ignorePhonemes) {
                ufData = UtaformatixProcessor.clearPhonemes(ufData);
            }

            // 2. Japanese Conversion (Affects lyrics structure)
            if (options.japaneseConversion) {
                // However, porting strictly from reference `Conversion.kt` doesn't seem to take source type as arg?
                // Ah, `convertJapaneseLyrics` in `Conversion.kt` takes `project` and `targetType`.
                // And it gets `sourceType` from `project.japaneseLyricsType`.
                // In our port, `convertJapaneseLyrics` calls `analyseJapaneseLyricsTypeForProject`.
                // So effectively it "Auto" detects.
                // If we want to support manual source type selection, we might need to modify `japaneseLyrics.ts` to accept it.
                // For now, let's assume "Auto" behavior as per reference `Conversion.kt`.

                ufData = UtaformatixProcessor.convertJapanese(ufData, options.japaneseConversion.targetType);
            }

            // 3. Lyrics Replacement (General)
            if (options.lyricsReplacement && options.lyricsReplacement.length > 0) {
                ufData = UtaformatixProcessor.replaceLyrics(ufData, options.lyricsReplacement);
            }

            // 4. Chinese Conversion
            if (options.chineseConversion && options.useDictionary) {
                ufData = UtaformatixProcessor.convertToPinyin(ufData, options.useDictionary);
            }

            // 5. Lyrics Mapping
            if (options.lyricsMapping && options.lyricsMapping) {
                ufData = UtaformatixProcessor.mapLyrics(ufData, options.lyricsMapping);
            }

            // 6. Phoneme Mapping
            if (options.phonemeMapping) {
                ufData = UtaformatixProcessor.mapPhonemes(ufData, options.phonemeMapping);
            }

            // 7. Short Rests
            if (options.fillShortRests) {
                const threshold = options.fillShortRestsThreshold || 30; // 30 ticks = 64th note at 480 TPQN
                ufData = UtaformatixProcessor.fillData(ufData, threshold);
            }

            const processedJson = JSON.stringify(ufData);
            processedProject = ufDataToProject(processedJson);
        }

        // 2. Generate Output
        const result = await this.generateOutput(processedProject, outputFormat);

        return {
            blob: result.blob,
            fileName: result.fileName
        };
    }

    private static detectFormat(filename: string): SupportedFormat | null {
        const ext = filename.split('.').pop()?.toLowerCase();
        if (!ext) return null;
        if (['mid', 'midi'].includes(ext)) return 'mid';
        if (['xml', 'musicxml'].includes(ext)) return 'musicxml';
        if (ext === 'mxl') return 'mxl';
        return ext as SupportedFormat;
    }

    private static async parseInput(file: File, format: SupportedFormat): Promise<ProjectContainer> {
        // Default params: simpleImport=false, multipleMode=false, defaultLyric='a'
        const params = new ImportParams(false, false, 'a');

        switch (format) {
            case 'mid': return parseStandardMid(file, params);
            case 'vsqx': return parseVsqx(file, params);
            case 'vpr': return parseVpr(file, params);
            case 'ust': return parseUst([file], params); // UST often requires multiple files, but handling single for now
            case 'ustx': return parseUstx(file, params);
            case 'ccs': return parseCcs(file, params);
            case 'svp': return parseSvp(file, params);
            case 's5p': return parseS5p(file, params);
            case 'xml':
            case 'musicxml': return parseMusicXml(file, params);
            case 'mxl': {
                try {
                    const zip = await JSZip.loadAsync(file);
                    const xmlFile = await this.findMusicXmlInMxl(zip);
                    if (xmlFile) {
                        const content = await xmlFile.async('arraybuffer');
                        const fakeFile = new File([content], xmlFile.name);
                        return parseMusicXml(fakeFile, params);
                    }
                    throw new Error('No .xml file found in .mxl archive');
                } catch (e) {
                    console.error('Failed to parse .mxl archive:', e);
                    throw e;
                }
            }
            case 'dv': return parseDv(file, params);
            case 'vsq': return parseVsq(file, params);
            case 'ppsf': return parsePpsf(file, params);
            case 'tssln': return parseTssln(file, params);
            case 'ufdata': return parseUfData(file, params);
            default: throw new Error(`Unsupported import format: ${format}`);
        }
    }

    private static async generateOutput(project: ProjectContainer, format: SupportedFormat): Promise<ExportResult> {
        // Default params: convertPitch=true
        const params = new ConversionParams(true);

        switch (format) {
            case 'mid': return generateStandardMid(project, params);
            case 'vsqx': return generateVsqx(project, params);
            case 'vpr': return generateVpr(project, params);
            case 'ust': return generateUstZip(project, params);
            case 'ustx': return generateUstx(project, params);
            case 'ccs': return generateCcs(project, params);
            case 'svp': return generateSvp(project, params);
            case 's5p': return generateS5p(project, params);
            case 'musicxml': return generateMusicXmlZip(project, params);
            case 'dv': return generateDv(project, params);
            case 'vsq': return generateVsq(project, params);
            case 'tssln': return generateTssln(project, params);
            case 'ufdata': return generateUfData(project, params);
            default: throw new Error(`Unsupported export format: ${format}`);
        }
    }
}
