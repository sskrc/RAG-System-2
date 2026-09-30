// Whether a text with no telling extension is a comma-separated table.
//
// A comma on the first line used to be enough, which turned JSON arrays, YAML
// and source code into a CSV table (PA-269). A table is several records with
// the same number of fields, so that is what is checked, on a bounded prefix:
// the check runs on every edit.

/** How much of the text is looked at. */
const SAMPLE_CHARS = 64 * 1024;
/** Records compared; enough to tell a table from prose with commas. */
const SAMPLE_RECORDS = 50;

export function looksLikeCsv(text: string): boolean {
    const cut = text.length > SAMPLE_CHARS;
    const sample = cut ? text.slice(0, SAMPLE_CHARS) : text;
    const counts: number[] = [];
    let fields = 1;
    let inQuotes = false;
    let blank = true;
    // The record the sample cut through is incomplete; it is not counted.
    for (let i = 0; i < sample.length && counts.length < SAMPLE_RECORDS; i++) {
        const ch = sample[i];
        if (ch === '"') {
            // `""` inside a quoted field is an escaped quote; toggling twice keeps the state.
            inQuotes = !inQuotes;
            blank = false;
        } else if (inQuotes) {
            continue;
        } else if (ch === ',') {
            fields++;
            blank = false;
        } else if (ch === '\n') {
            if (!blank) counts.push(fields);
            fields = 1;
            blank = true;
        } else if (ch !== '\r' && ch !== ' ' && ch !== '\t') {
            blank = false;
        }
    }
    if (!cut && !blank && !inQuotes && counts.length < SAMPLE_RECORDS) counts.push(fields);
    return counts.length >= 2 && counts[0] >= 2 && counts.every(n => n === counts[0]);
}
