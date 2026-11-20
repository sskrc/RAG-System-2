/** The fences drawn as a table: `csv`, `tsv`, and the `-h` forms whose first row is the header. */
export const DELIMITED_TABLE_LANGUAGES: Record<string, { delimiter: string; hasHeader: boolean }> = {
    csv: { delimiter: ',', hasHeader: false },
    'csv-h': { delimiter: ',', hasHeader: true },
    tsv: { delimiter: '\t', hasHeader: false },
    'tsv-h': { delimiter: '\t', hasHeader: true },
};

/**
 * The most cells one of them is drawn as. A table is as large as the text the model wrote, and each cell is an
 * element: past this the block is drawn as the code it also is, which costs one text node.
 */
export const MAX_TABLE_CELLS = 20_000;

export const parseDelimitedTable = (text: string, delimiter: string): string[][] => {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let inQuotes = false;

    const pushField = () => {
        row.push(field);
        field = '';
    };
    const pushRow = () => {
        pushField();
        rows.push(row);
        row = [];
    };

    for (let i = 0; i < text.length; i += 1) {
        const char = text[i];
        if (inQuotes) {
            if (char === '"') {
                if (text[i + 1] === '"') {
                    field += '"';
                    i += 1;
                } else {
                    inQuotes = false;
                }
            } else {
                field += char;
            }
        } else if (char === '"' && field === '') {
            inQuotes = true;
        } else if (char === delimiter) {
            pushField();
        } else if (char === '\n') {
            pushRow();
        } else if (char !== '\r') {
            field += char;
        }
    }
    if (field !== '' || row.length > 0) {
        pushRow();
    }

    return rows.filter((cells) => cells.length > 1 || cells[0] !== '');
};

/** Whether `rows` is small enough to be drawn as a table. */
export const isDrawableAsTable = (rows: readonly (readonly string[])[]): boolean =>
    rows.reduce((count, cells) => count + cells.length, 0) <= MAX_TABLE_CELLS;
