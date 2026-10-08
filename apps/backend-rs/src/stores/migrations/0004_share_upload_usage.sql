-- 0004: 書き込みを許した共有ごとに、受け手が置いた量と件数を数える (SC-40)
--
-- 共有の受け手 (リンクが漏れれば誰でも) は、要求をくり返してデータディレクトリの
-- 空きを使い切れた。共有ごとの上限 (FS_SHARE_UPLOAD_MAX_BYTES・
-- FS_SHARE_UPLOAD_MAX_FILES) の元になる数を、取り込みの前に条件付きの UPDATE で
-- 取る。共有を消すと行も消える。dev の DB にも要るので 0001 ではなく番号付きの
-- ファイルにした (0003 と同じ理由)。
CREATE TABLE share_upload_usage (
    token TEXT PRIMARY KEY REFERENCES shares(token) ON DELETE CASCADE,
    bytes INTEGER NOT NULL DEFAULT 0 CHECK (bytes >= 0),
    files INTEGER NOT NULL DEFAULT 0 CHECK (files >= 0)
);
