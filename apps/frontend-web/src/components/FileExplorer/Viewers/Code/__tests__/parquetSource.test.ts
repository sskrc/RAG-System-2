import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openParquet, readParquetRows } from '../parquetSource';
import { bytesFile, serveFile } from '../../../../../lib/__tests__/fakeRangeServer';

// 400 rows (id int32, name string, value double) in 4 row groups of 100,
// uncompressed, written by pyarrow: 12.8 KB, each row group about 2.8 KB.
const ROWS = new Uint8Array(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rows.parquet')));

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('Parquet over Range (PA-188)', () => {
    it('reads the footer and only the row group of the page', async () => {
        const log = serveFile(bytesFile(ROWS));
        // A footer read smaller than the file, as a multi-GB file would have.
        const source = await openParquet('/api/fs/files/x', { footerFetchBytes: 2048 });
        expect(source.columns).toEqual(['id', 'name', 'value']);
        expect(source.totalRows).toBe(400);

        const rows = await readParquetRows(source, 200, 300);
        expect(rows).toHaveLength(100);
        expect(rows[0]).toEqual([200, 'row-200', 100]);
        expect(rows[99]).toEqual([299, 'row-299', 149.5]);

        const served = log.reduce((sum, r) => sum + r.served, 0);
        expect(log.every((r) => r.status === 206)).toBe(true);
        // Probe + footer + one row group: well under half of the file.
        expect(served).toBeLessThan(ROWS.length / 2);
    });

    it('does not read again for a page it has already shown', async () => {
        const log = serveFile(bytesFile(ROWS));
        const source = await openParquet('/api/fs/files/x', { footerFetchBytes: 2048 });
        await readParquetRows(source, 0, 100);
        const before = log.length;
        await readParquetRows(source, 0, 100);
        expect(log.length).toBe(before);
    });
});
