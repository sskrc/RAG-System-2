import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatSize } from '../../../utils/fileUtils';
import type { PreviewText } from '../utils/previewText';
import type { TextEditorChangeMeta } from './previewTypes';
import { loadTextEditor } from './textEditorModule';

const TextEditor = React.lazy(loadTextEditor);

type LoadedText = Extract<PreviewText, { kind: 'text' }>;

interface PreviewTextEditorProps {
  value: string;
  onChange: (value: string, meta?: TextEditorChangeMeta) => void;
  filename: string;
  fileUuid: string;
  sizeBytes: number;
  /** Shared, or nobody saves it: no edits. A cut or non-UTF-8 text is read-only too. */
  editable: boolean;
  /** What the read found about the text, for the notes above a read-only one. */
  loaded: LoadedText | null;
  shareToken?: string;
  onPeerCountChange: (peers: number) => void;
  /** A line to show and select when the text is there (1-based): an answer's source. */
  revealLine?: number;
}

/**
 * The text editor, with a note when what it shows cannot be saved as is.
 *
 * Past PREVIEW_TEXT_MAX_BYTES only the head is loaded. It is shown read-only:
 * saving it would cut the file there, and a read-only editor opens no
 * collaborative session (which would read the whole file on the server and
 * send it back). Text that is not UTF-8 (PA-34) is shown decoded for the
 * screen and read-only too: saving would write that decoding back as UTF-8
 * and lose the original bytes, and the collaborative session refuses the
 * file for the same reason.
 */
const PreviewTextEditor: React.FC<PreviewTextEditorProps> = ({
  value,
  onChange,
  filename,
  fileUuid,
  sizeBytes,
  editable,
  loaded,
  shareToken,
  onPeerCountChange,
  revealLine,
}) => {
  const { t } = useTranslation();
  const cut = loaded?.truncated ? loaded : null;
  const notUtf8 = loaded?.notUtf8 ?? null;
  const editor = (
    <TextEditor
      value={value}
      onChange={onChange}
      filename={filename}
      fileUuid={fileUuid}
      fileSizeBytes={sizeBytes}
      readOnly={!editable || Boolean(cut) || Boolean(notUtf8)}
      shareToken={shareToken}
      onPeerCountChange={onPeerCountChange}
      revealLine={revealLine}
    />
  );
  if (!cut && !notUtf8) return editor;
  return (
    <div className="vw-shell">
      {notUtf8 && (
        <div className="vw-note vw-note--ruled" role="status">
          {t(notUtf8.shownAs === 'utf-8' ? 'preview.textNotUtf8Unknown' : 'preview.textNotUtf8', {
            encoding: notUtf8.shownAs === 'shift_jis' ? 'Shift_JIS' : 'EUC-JP',
          })}
        </div>
      )}
      {cut && (
        <div className="vw-note vw-note--ruled" role="status">
          {t('preview.textTruncated', {
            loaded: formatSize(cut.loadedBytes),
            total: formatSize(cut.totalBytes ?? sizeBytes),
          })}
        </div>
      )}
      {editor}
    </div>
  );
};

export default PreviewTextEditor;
