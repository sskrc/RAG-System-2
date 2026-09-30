/*
 * Parquet over Range requests, for ParquetPreview.
 *
 * hyparquet reads the footer and then only the column chunks of the row
 * groups a page touches, if it is given an AsyncBuffer instead of the whole
 * file. The preview used to `res.arrayBuffer()` the file first, so a
 * multi-GB table downloaded in full (and failed past 2 GB) to show 100 rows
 * (PA-188).
 */
import { cachedAsyncBuffer, parquetMetadataAsync, parquetReadObjects, parquetSchema } from 'hyparquet';
import type { AsyncBuffer, FileMetaData } from 'hyparquet';
import { openRangeBuffer } from '../../../../lib/rangeBuffer';

export interface ParquetSource {
    file: AsyncBuffer;
    metadata: FileMetaData;
    columns: string[];
    totalRows: number;
}

/** hyparquet's own default: the last 512 KiB usually hold the whole footer. */
const FOOTER_FETCH_BYTES = 1 << 19;

export const openParquet = async (
    url: string,
    options: { signal?: AbortSignal; footerFetchBytes?: number } = {},
): Promise<ParquetSource> => {
    const footerFetchBytes = options.footerFetchBytes ?? FOOTER_FETCH_BYTES;
    // The cache keeps page turns from re-reading the footer and the chunks
    // of a row group already shown; a file smaller than one footer read is
    // read once.
    const file = cachedAsyncBuffer(await openRangeBuffer(url, { signal: options.signal }), { minSize: footerFetchBytes });
    const metadata = await parquetMetadataAsync(file, { initialFetchSize: footerFetchBytes });
    const columns = parquetSchema(metadata).children.map(child => child.element.name);
    return { file, metadata, columns, totalRows: Number(metadata.num_rows) };
};

/** Rows [rowStart, rowEnd) as arrays in column order. */
export const readParquetRows = async (source: ParquetSource, rowStart: number, rowEnd: number): Promise<unknown[][]> => {
    const objects = await parquetReadObjects({
        file: source.file,
        metadata: source.metadata,
        rowStart,
        rowEnd,
        // With an offset index, read only the pages of these rows, not the
        // whole column chunk of the row group.
        useOffsetIndex: true,
    });
    return objects.map(obj => source.columns.map(col => (obj as Record<string, unknown>)[col]));
};
