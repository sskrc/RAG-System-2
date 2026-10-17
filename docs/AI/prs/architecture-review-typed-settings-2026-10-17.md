# エンドポイントの表と外部のサービスの設定を、JSON の文字列から型にした (段 C5、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 C5 (AR-36)。前の段: `architecture-review-settings-types-2026-10-17.md`。

`ai_endpoints` と `external_services` は、設定の表の上でも JSON の文字列だった。設定の連鎖を何度も通さないために JSON 1 本にした、という理由は、段 C1 で連鎖が無くなって消えていた。塊の中身は型で検査されず、サーバーは `parse_ai_endpoints`・`reverse_geocoding_endpoint` で、フロントは `parseAiEndpoints`・`normalizeExternalServices` で、それぞれ読み直していた。フロントの型 (`AiEndpointEntry`・`ExternalServicesConfig`) と既定値 (`DEFAULT_EXTERNAL_SERVICES`) も手書きだった。

## 変えたこと

- `ai_endpoints` は `Vec<AiEndpoint>`。
  - env と設定 DB は、行ごとに読む (`parse_ai_endpoints`。型の違う行・知らないサービス・URL の無い行は、その行だけを捨てて警告する。PA-115)。
  - PATCH とセットアップは、型のとおりに受け、`normalize_ai_endpoints` (空白・グループ・id・チャットの既定は 1 行) を通して検査する。知らないサービスと URL の無い行は `ai_endpoints.<i>.service`・`.url` の間違いになる。
  - 行の `caption`・`chat_default` はいつも出す (TS で boolean)。
  - `resolve_ai_endpoints` (空なら既定の表) は消した。表が空のときは設定の検査が拒むので、読み手は `settings.ai_endpoints` をそのまま使う。`default_chat_group` は行を受ける。
- `external_services` は `common::external_services::ExternalServices` (キーは camelCase、足りないキーは既定、知らないキーは拒む)。
  - 逆ジオコーディングの行き先は `reverse_geocoder()` (全体のスイッチ・自分のスイッチ・URL)。
  - 公開のシェルの設定は、ジオコーダの URL を空にして出す (`for_the_browser`、SR-85)。設定の表の行ごとの「公開で見せる形」(`SettingValue::public_view`) として、表が当てる。
  - URL は、空 (その機能を止める) か http(s) でなければ `external_services.<キー>` の間違いになる。
- 設定の表に、型ごとの読み方の口を足した: 保存した行の読み方 (`from_stored`)、どこから来ても同じ形にする (`normalized`)、公開で見せる形 (`public_view`)。
- 生成する TS に `AiEndpoint`・`ExternalServices`・`ExternalServiceSwitches`・`AI_ENDPOINT_SERVICES`・`DEFAULT_EXTERNAL_SERVICES` を足した。
- フロント:
  - 設定のフォームは行の配列をそのまま編集する。外部のサービスの欄はオブジェクトを編集し、保存のときに 1 度だけ空白を取る (`trimExternalServices`、PA-291)。
  - ビューアの外部のサービスは、公開のシェルの設定のオブジェクトを使う。
  - `parseAiEndpoints`・`normalizeExternalServices`・`externalServicesForSave`・手書きの型と既定値を消した。サービスの一覧 (`EXTERNAL_SERVICE_IDS`) は、生成した既定のスイッチから作る。

## 確かめたこと

- 全体の試験 (Rust 1530 件、フロント 1812 件。TS の読み直しの試験は、読み直しごと消えた)・clippy・tsc・eslint・`scripts/check-settings-registry.sh` が通った。
- dev に入れて確かめた。
  - 設定 DB の `ai_endpoints` と `external_services` の行は、段 C1 の形 (JSON の文字列) だったので、中身の配列・オブジェクトに写した (元は `system_config.db.bak-c5-2026-10-17`)。
  - `GET /api/fs/config` は 9 行の表とオブジェクトを返す。公開のシェルの設定の `geocodingUrl` は空。
  - 設定の画面にエンドポイントの 9 行と地図のタイルの欄が出て、何も変えずに保存すると「設定を更新しました」になる。保存の後も 9 行のまま。チャットの `/ai/status` には LLM の 5 行が出る (CDP)。
