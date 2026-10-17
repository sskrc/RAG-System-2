# フロントの設定の型を Rust の表から作り、フロントの検査をやめた (段 C4、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 C4 (AR-36)。前の段: `architecture-review-settings-2026-10-17.md`。

段 C1〜C3 で、バックエンドの設定は宣言の表 1 つになった。フロントには、型 (`UnifiedConfig`・`BackendConfig`・`ShellConfig`)、既定値 (`defaultUnifiedConfig`・`defaultShellConfig`)、検査 (`validateUnifiedConfig`・`validateBackendAccess`) の手書きの写しが残っていた。検査の文言は英語の固定で、i18n を通らなかった。

## 変えたこと

- 型の生成: `common/settings.rs` の試験 `the_frontend_types_are_generated_from_the_settings` が、ts-rs (開発時の依存だけ) で `apps/frontend-web/src/types/settings.generated.ts` を作る。
  - 中身: `Settings`・`BackendConfig`・`StoragePool`・`BackendType`・`Permission`・`Language`・`AuditLevel`・`Invalid`・`SettingError`、表の種類ごとのキー (`PublicSettingKey`・`SecretSettingKey`・`BootSettingKey`)、`PublicSettings`、公開の行の既定値 `DEFAULT_PUBLIC_SETTINGS`、全部が既定の `EXAMPLE_SETTINGS` (試験の出発点)。
  - 表に行を足すと生成物が変わり、書き直す (`RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types`) までは試験が落ちる。
- バックエンドの種類は `BackendType` (`object`・`fs`・`gdrive`) の列挙型にした。Rust の文字列の比べ方 (`backend_type == "object"`) と、バリデーションの「知らない種類」の枝が消えた。`BackendConfig` の未設定の欄は JSON に出さない (TS では `field?: T | null`)。
- フロント:
  - `types/config.ts` は生成物の型を名前を変えずに出す。`UnifiedConfig` は `Settings` に、セットアップの画面だけの `oidc_client_secret_configured` を足したもの。`ShellConfig` は `PublicSettings`。
  - `defaultUnifiedConfig`・`normalizeConfig`・`parseBackendsMaybeString`・`validateUnifiedConfig`・`validateBackendAccess` を消した。設定の画面とセットアップの画面は、サーバーが返した設定をそのまま持つ。
  - 保存を断られたら、サーバーの `fields` を読み (`settingErrorsOf`)、キーと訳した理由で言う (`describeSettingErrors`、訳は `settings.invalid.<code>`)。`ApiError` は応答の本文 (`body`) を持つようにした。
  - セットアップの画面の OIDC の戻り先は、環境が言わなければこのページのオリジンで埋める (前は既定値の写しの中にあった)。
  - `SelectMenu` は値の型 (`Language`・`AuditLevel`) を受ける。
- `scripts/settings-registry-allow.txt` に、試験だけが読む `RAG_WRITE_GENERATED` を足した。

## 確かめたこと

- 全体の試験 (Rust 1528 件、フロント 1824 件)・clippy・tsc・eslint・`scripts/check-settings-registry.sh` が通った。
- dev に入れて確かめた。
  - 設定の画面で、インスタンス名を空にして保存すると、「設定の更新に失敗しました: instance_name: 入力してください」と出て、保存されない (CDP)。
  - 数の欄 (`ai_index_batch_size` を 0) は、入力の `min` でブラウザが先に止める。サーバーまで届かない。
