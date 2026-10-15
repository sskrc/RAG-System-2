/**
 * What the file preview reads about a file besides its bytes. Shared by the
 * overlay and the hooks it is built from.
 */

export interface PreviewRichStream {
  codec_type?: string;
  width?: unknown;
  height?: unknown;
  avg_frame_rate?: unknown;
  r_frame_rate?: unknown;
  codec_long_name?: unknown;
  codec_name?: unknown;
  pix_fmt?: unknown;
  tags?: Record<string, unknown>;
  [key: string]: unknown;
}

/** `GET files/:uuid/metadata/rich`: the media probe, the archive type, the MIME. */
export interface PreviewRichMetadata {
  archive_type?: string | null;
  mime?: string | null;
  mime_type?: string | null;
  size?: number | null;
  format?: {
    tags?: Record<string, unknown>;
    duration?: unknown;
    size?: unknown;
    format_name?: unknown;
    [key: string]: unknown;
  };
  tags?: Record<string, unknown>;
  streams?: PreviewRichStream[];
  [key: string]: unknown;
}

/** What the text editor says about a change: who made it, and whether the text now differs from what is saved. */
export type TextEditorChangeMeta = {
  source?: 'local' | 'remote' | 'initial' | 'reset';
  isDirty?: boolean;
  savedContent?: string;
};
