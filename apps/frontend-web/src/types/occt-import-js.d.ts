declare module 'occt-import-js' {
    export interface OcctImportOptions {
        locateFile?: (path: string, prefix: string) => string;
        print?: (...args: unknown[]) => void;
        printErr?: (...args: unknown[]) => void;
    }

    export interface OcctImportParams {
        linearUnit?: 'millimeter' | 'centimeter' | 'meter' | 'inch' | 'foot';
        linearDeflectionType?: 'bounding_box_ratio' | 'absolute_value';
        linearDeflection?: number;
        angularDeflection?: number;
    }

    export interface OcctNode {
        name: string;
        meshes: number[];
        children: OcctNode[];
    }

    export interface OcctMeshFace {
        first: number;
        last: number;
        color: [number, number, number] | null;
    }

    export interface OcctMesh {
        name?: string;
        color?: [number, number, number];
        brep_faces?: OcctMeshFace[];
        attributes: {
            position: { array: number[] };
            normal?: { array: number[] };
        };
        index: { array: number[] };
    }

    export interface OcctImportResult {
        success: boolean;
        root?: OcctNode;
        meshes?: OcctMesh[];
    }

    export interface OcctImportInstance {
        ReadBrepFile(content: Uint8Array, params: OcctImportParams | null): OcctImportResult;
        ReadStepFile(content: Uint8Array, params: OcctImportParams | null): OcctImportResult;
        ReadIgesFile(content: Uint8Array, params: OcctImportParams | null): OcctImportResult;
        ReadFile(format: string, content: Uint8Array, params: OcctImportParams | null): OcctImportResult;
    }

    export default function occtImportJs(options?: OcctImportOptions): Promise<OcctImportInstance>;
}
