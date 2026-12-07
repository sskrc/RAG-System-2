// jsroot ships types for its bare name only; the sub-paths this viewer imports are declared here.

declare module 'jsroot/core' {
    export const settings: { PreferSavedPoints: boolean; [key: string]: unknown };
}

declare module 'jsroot/io' {
    export interface RootKey {
        fName: string;
        fTitle: string;
        fClassName: string;
        fCycle: number;
        fObjlen: number;
    }
    export interface RootDirectory {
        fKeys: RootKey[];
    }
    export interface RootFile extends RootDirectory {
        readObject(name: string): Promise<unknown>;
        readDirectory(name: string, cycle?: number): Promise<RootDirectory | null>;
    }
    export class FileProxy {
        openFile(): Promise<boolean>;
        getFileName(): string;
        getFileSize(): number;
        readBuffer(pos: number, length: number): Promise<DataView | null>;
        closeFile(): void;
    }
    export function openFile(source: string | ArrayBuffer | FileProxy): Promise<RootFile>;
}

declare module 'jsroot/draw' {
    export function draw(dom: HTMLElement, object: unknown, option?: string): Promise<unknown>;
    export function cleanup(dom: HTMLElement): void;
}
