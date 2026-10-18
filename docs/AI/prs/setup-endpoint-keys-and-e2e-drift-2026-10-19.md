# セットアップの画面が AI のエンドポイントの API キーを返すのを止め、画面の台本の古い模擬 2 つを直した (2026-10-19)

画面の台本 (`apps/frontend-web/e2e/`) の場面のうち、`setup` と `vwc-cad` の 2 つが、前の版と後の版のどちらのビルドでも落ちていた。どちらも模擬か台本が古くなっていた。`setup` の模擬をサーバーに合わせる途中で、サーバーの側にも穴が見つかった。

## 見つけたこと

- **`setup` の場面**: 模擬は、`backends` を JSON の文字列で、OIDC の秘密を `oidc_client_secret_configured` の旗で返していた。設定の表 (`architecture-review-settings-2026-10-17.md`) からは、サーバーの `/api/setup/defaults` は `backends` を配列で返し、秘密は `configured_secrets` に名前で出す。そのためフォームは `config.backends.map` で止まり、画面全体がエラーの境界になっていた。続く `config.ai_endpoints.map` でも止まった (模擬に `ai_endpoints` が無かった)。
- **サーバーがエンドポイントの API キーを返していた**: `/api/setup/defaults` は `ai_endpoints` をそのまま返していた。OpenAI 互換の行の `api_key` もそのまま出ていた。
  - この経路はトークンが要らず、セットアップが済むまで誰でも読める。env (`AI_ENDPOINTS`) で鍵を設定してあれば、その鍵が見えた。
  - PA-114 (`project-audit-fixes-2026-09-26.md`) で、この画面は秘密を返さないことにした。しかし、エンドポイントの鍵はその対象に入っていなかった。
- **`vwc-cad` の場面**: 台本は、テキストエディタの「CAD ビュー」のタブを待っていた。段 W5 (`architecture-review-editor-previews-2026-10-18.md`) で、STEP を読まずに仮の立方体を描く CAD の部品を消した。そのため `part.step.gz` は、読むだけのテキストとして開いていた。
  - 段 W4 で、gzip の中身を「バイト列から描ける行」(`fromBytes`) に渡す仕組みができていた。しかし、STEP の行はその対象に入っていなかった。

## 変えたこと

- **`ai_endpoints` を Secret の行にした** (`core/src/settings.rs`)。
  - セットアップの画面には、鍵を持つ行の `api_key` を空文字にして返す。`configured_secrets` には `ai_endpoints` が入る。
  - フォームから空のまま戻った鍵は、同じ id の設定済みの行の鍵を残す。
  - フォームは、空文字で来た鍵の欄に「設定済み (空欄のままなら変更しない)」と出す。
  - 管理者の設定の画面 (`/api/fs/config`) は、今までどおり値を返す。
- **`.step.gz` を STEP のビューアで開くようにした**。StepPreview が `bytes` を受け、表の行に `fromBytes` を付けた。
  - `importStep` は buffer を worker に移す (渡した側からは使えなくなる)。そのため、渡された bytes は写しを送る。
- 使われなくなった訳語 `cadView`・`cadNote` を消した (ja・en)。
- **模擬と台本を直した**。
  - `setup` の defaults をサーバーの形にした: `backends` は配列、`ai_endpoints` (鍵は空文字) と `external_services` を足し、`configured_secrets` を付けた。
  - 2 つの `backends` の模擬から、もう無い `db_connection` を消した。
  - `vwc-cad` は、STEP のビューアが描いたこと (メッシュの数) を待つ。

## 確かめたこと

- 試験: rag-core の `secrets_are_not_shown_and_a_blank_one_keeps_the_configured` に鍵を持つ行を足した。見るのは次の 3 点。
  - 鍵を空で返すこと。
  - 同じ id の行は鍵を残すこと。
  - 別の id の行は鍵を残さないこと。
- clippy は 0 件。試験は fs 1,318 件・rag-core 270 件・vitest 1,863 件が通り、設定の表の検査と settings-reference の一致も通った。TS の型の生成は `SecretSettingKey` の 1 行だけが変わった。
- 画面:
  - `setup` と `vwc-cad` が両方のテーマで撮れた。前は、エラーの境界で止まるか、待ちが切れていた。
  - `setup` の画面では、OpenAI の行の鍵の欄に「設定済み」と出た。
  - `vwc-cad` は立方体を描いた (1 meshes・12 faces)。
  - 変えていない場面 (settings・settings-smb・vwc-step・gzip の 3 つ) は、HEAD のビルドと差 0。
- **実機のセットアップの画面 (dev) では確かめていない。**
