export type DataEngineKind = 'duckdb' | 'arrow' | 'access';

const ARROW = new Set(['arrow', 'feather', 'arrows', 'ipc']);
const ACCESS = new Set(['mdb', 'accdb', 'eap', 'eapx']);

/** Which reader a file name goes to (the registry sends only these extensions here). */
export function dataEngineKind(filename: string): DataEngineKind | null {
    const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
    if (ext === 'duckdb' || ext === 'ddb') return 'duckdb';
    if (ARROW.has(ext)) return 'arrow';
    if (ACCESS.has(ext)) return 'access';
    return null;
}
