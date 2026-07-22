export interface OtoParameter {
    filename: string;
    alias: string;
    offset: number;
    consonant: number;
    blank: number;
    preutterance: number;
    overlap: number;
}

export class OtoParser {
    static parse(otoBuffer: ArrayBuffer): Map<string, OtoParameter> {
        const decoder = new TextDecoder('shift-jis');
        const otoContent = decoder.decode(otoBuffer);
        const map = new Map<string, OtoParameter>();
        const lines = otoContent.split(/\r?\n/);

        for (const line of lines) {
            if (!line || line.startsWith('#')) continue;

            // e.g. "あ.wav=あ,100,50,0,10,20"
            const eqIndex = line.indexOf('=');
            if (eqIndex === -1) continue;

            const filename = line.substring(0, eqIndex);
            const dataStr = line.substring(eqIndex + 1);
            const parts = dataStr.split(',');

            if (parts.length >= 6) {
                const alias = parts[0] ? parts[0] : (filename.endsWith('.wav') ? filename.slice(0, -4) : filename);
                const offset = parseFloat(parts[1]) || 0;
                const consonant = parseFloat(parts[2]) || 0;
                const blank = parseFloat(parts[3]) || 0;
                const preutterance = parseFloat(parts[4]) || 0;
                const overlap = parseFloat(parts[5]) || 0;

                map.set(alias, {
                    filename,
                    alias,
                    offset,
                    consonant,
                    blank,
                    preutterance,
                    overlap
                });
            }
        }
        return map;
    }
}
