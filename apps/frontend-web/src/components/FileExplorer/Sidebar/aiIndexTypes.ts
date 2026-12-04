export interface AiIndexUnit {
    point_id?: string;
    unit_index: number;
    /** A code: the catalogs name it (`sidebar.aiIndexUnitTypes`). */
    unit_type: string;
    modality: string;
    /** A code: the catalogs name it (`sidebar.aiIndexSearchRoles`). */
    search_role: string;
    filename?: string | null;
    path?: string | null;
    summary?: string | null;
    source_text?: string | null;
    display_text?: string | null;
    search_text?: string | null;
    embedding_text?: string | null;
    payload_keys?: string[];
    payload?: Record<string, unknown>;
    custom_fields?: Record<string, unknown>;
    caption_text?: string | null;
    caption_provider?: string | null;
    caption_model?: string | null;
    caption_device?: string | null;
    caption_warnings?: unknown;
    ocr_text?: string | null;
    ocr_provider?: string | null;
    ocr_device?: string | null;
    ocr_chunk?: number | null;
    ocr_warnings?: unknown;
}

export interface AiIndexReport {
    summary?: string | null;
    /**
     * Where the summary stands: `ready`, `none` (nothing indexed yet), or
     * `stale` (the file changed after it was indexed; nothing is shown until
     * it is indexed again).
     */
    summary_status?: 'ready' | 'none' | 'stale' | 'not_indexed' | 'failed';
    file_uuid?: string | null;
    filename?: string | null;
    path?: string | null;
    collection?: string | null;
    schema_version?: number | null;
    point_count?: number | null;
    counts?: {
        unit_types?: Record<string, number>;
        search_roles?: Record<string, number>;
        modalities?: Record<string, number>;
    };
    index_shape?: {
        storage?: string | null;
    };
    units?: AiIndexUnit[];
}
