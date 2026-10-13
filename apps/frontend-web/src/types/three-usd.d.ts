// three ships its USD parsers and composer without type declarations (only USDLoader has them).
// usdParse.ts runs the parsers in a worker and usdImport.ts composes on the page (SE-46).
declare module 'three/examples/jsm/loaders/usd/USDAParser.js' {
    export class USDAParser {
        parseData(text: string): { specsByPath: Record<string, unknown> };
    }
}

declare module 'three/examples/jsm/loaders/usd/USDCParser.js' {
    export class USDCParser {
        parseData(buffer: ArrayBuffer): { specsByPath: Record<string, unknown> };
    }
}

declare module 'three/examples/jsm/loaders/usd/USDComposer.js' {
    import type { Group, LoadingManager } from 'three';

    export class USDComposer {
        constructor(manager?: LoadingManager | null);
        compose(
            parsedData: { specsByPath: Record<string, unknown> },
            assets?: Record<string, unknown>,
            variantSelections?: Record<string, string>,
            basePath?: string,
        ): Group;
    }
}
