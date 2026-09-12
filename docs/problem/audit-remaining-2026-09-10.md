# 監査残作業 (2026-09-10 時点)

`audit-2026-09-06.md` (第 1 / 第 2 パス) と `audit-2026-09-07.md` (独立検証) の**未完了項目のみ**を
統合したもの。修正済み項目・良好と確認できた点は元ファイルごと削除した。
項目番号は元レポートのものを維持している (`B-n` = 09-07 の新規発見、それ以外 = 09-06)。

運用: 1 件直すごとに該当行のチェックボックスへ ✅ を付ける (先に付けない)。

- `[ ]` 未対応
- `[x] ✅ 対応済み`

---

## A. セキュリティ (優先度順)

### B-1. 内部トークンが「公開経路から任意 uid になりすませる万能鍵」
- [ ] 未対応 (重要度: **高** / 最優先)
- 場所: [api/mod.rs](../../apps/backend-rs/src/api/mod.rs) `auth_middleware` 1094-1107、
  [async-setup.sh](../../async-setup.sh) の Caddyfile 生成部 (3489-3600)
- 内容: `auth_middleware` は最初に `internal_token_matches` を見て、一致すれば
  **クライアントが送った `X-User-ID` をそのまま採用**し (妥当な数値ならそのまま、無ければ `0`)、
  以降の認証を全てスキップする。`uid = 0` は `Inode::is_visible` が無条件 true を返し、
  `is_admin_uid` も true を返すため事実上のスーパーユーザー。
  一方 Caddy は公開サイトで `X-Internal-Token` を剥がしておらず (`header_up -...` は Collabora 向けの
  `-Cookie` のみ)、`/api/fs/*` は `/api/v1/internal/*` に書き換えてバックエンドへ通すため、
  次のリクエストが**インターネット側から通る**:

  ```
  curl -H 'X-Internal-Token: <token>' -H 'X-User-ID: 0' https://<app>/api/fs/files
  ```

  同じトークンは AI ゲートウェイ (`http://:${AI_GATEWAY_PORT}` = 全インターフェース)、分離 AI ノード、
  各ワーカー、`ai_client_builder` の既定ヘッダにまで配られている。
  つまり **AI ノード 1 台の侵害 = 全ユーザーのファイルへの管理者アクセス**。
- 推奨:
  1. Caddy の公開サイト側 (`/api/fs*`, `/api/v1/public*`, `/api/wopi*`, `/dav*`, `/pages*`) に
     `header_up -X-Internal-Token` / `-X-User-ID` / `-X-User-Is-Admin` を追加。
  2. `auth_middleware` の内部トークン分岐を送信元アドレス (ループバック / プライベート帯) でガードする
     (`ConnectInfo<SocketAddr>` は axum で取得できる)。
  3. 中期: AI ノード向けと backend ワーカー向けでトークンを分け、AI 側トークンでは
     `X-User-ID` の指定を許さない (uid 0 に落とさない)。

### B-5 / 1-7. 可視性判定が 3 実装に分岐 → `VisibleInode` extractor へ寄せる
- [ ] 未対応 (重要度: 中 / 現状は fail-closed。09-06 の 1-7 と同一課題)
- 場所: [api/util.rs](../../apps/backend-rs/src/api/util.rs) `check_visible`、
  [common/inode.rs](../../apps/backend-rs/src/common/inode.rs) `Inode::is_visible`、
  [vfs/def.rs](../../apps/backend-rs/src/vfs/def.rs) `Vfs::is_visible`
- 内容: 3 つの判定が微妙に異なる。

  | | admin 集合 | uid==0 特例 | ゴースト走査 | 物理ストレージ bypass |
  | --- | --- | --- | --- | --- |
  | `check_visible` | `is_admin_uid` (静的+OIDC+NSS) | なし | あり | env で opt-in |
  | `Inode::is_visible` | 渡された集合のみ | **あり** | なし | なし |
  | `Vfs::is_visible` | 静的集合 + NSS | あり (内部で `Inode::is_visible`) | あり | なし |

  API 層で `Inode::is_visible` を直接使っているのは
  [api/media_meta.rs](../../apps/backend-rs/src/api/media_meta.rs) の 254 / 357 / 378 の 3 ハンドラのみ
  (rich metadata・OCR・文字起こし)。`state.admin_uids` を渡しているため
  **OIDC 由来の管理者と NSS グループ管理者が 404 になる**、かつディレクトリのゴースト走査が効かない。
  いずれも安全側に倒れるので現時点で漏洩はないが、「どちらを呼ぶか」がハンドラ作者任せである以上、
  逆向き (fail-open) の事故がいつ起きてもおかしくない。09-06 の 1-1〜1-6 の認可漏れも全て
  「ハンドラ作者が手作業で `check_visible` を呼ぶ」規約の抜けだった。
- 推奨: `:uuid` / `:ino` を取るルートで必ず可視性チェックを通す `FromRequestParts` 実装
  (`VisibleInode`) を用意し、該当ルートを extractor 経由に統一。少なくとも API 層からの
  `Inode::is_visible` 直接利用を禁止し `check_visible` に寄せる。
- 併せて解消できる項目:
  - **9-1** `extract_uid` の既定値 1000 — [api/util.rs:4](../../apps/backend-rs/src/api/util.rs#L4)、
    同じ `unwrap_or(1000)` が [api/mod.rs:791](../../apps/backend-rs/src/api/mod.rs#L791) と
    `tasks.rs` に計 3 箇所。ヘッダ欠落時に「最初の一般ユーザー」として振る舞う fail-open な既定値。
    extractor 化の際に `Option<u32>` を返して欠落は 401 にする。
  - **9-2** 期限判定・共有検証のコピペ — **一部解消済み (2026-09-12)**。
    `code-structure-audit.md` (対応完了につき 2026-09-12 に削除) の C-1 / C-3 で
    以下を処理した:
    - ✅ `expires_at` 判定の 3 重化 (`is_share_valid` / `ensure_page_authorized` /
      `verify_public_page`) → `api::util::is_expired()` に集約
    - ✅ `get_public_share_*` 11 ハンドラの 5 段の前置きコピペ →
      `resolve_public_share_target()` に一本化。`make_fake_user_headers` は
      戻り値 `PublicShareTarget` に内包したので呼び忘れが起きない形になった
    - ✅ 未認証到達面のテスト 0 件 → `public_share_access_tests` 5 件
      (期限 / パスワード cookie / path 脱出 / 共有外 uuid。変異テストで有効性確認済み)

    **残り**: 公開写真エンドポイントは実測すると既に `ensure_photo_share_context`
    (19 箇所) で前置きが 1 行に畳まれており、残る重複は
    `make_fake_user_headers` + 委譲の 3 箇所のみ。25 個すべてが繰り返し、という
    見立ては実測と違った。`ShareContext` / `VisibleInode` extractor 化 (本項の本筋)
    は未着手。

### B-2. 管理者権限の剥奪が最長 7 日反映されない
- [ ] 未対応 (重要度: 中)
- 場所: [api/mod.rs](../../apps/backend-rs/src/api/mod.rs) 1171、
  [api/auth.rs](../../apps/backend-rs/src/api/auth.rs) 139-185
- 内容: admin 判定の権威は**セッション Cookie に焼かれた `admin` フラグ**。
  `auth_middleware` は毎リクエスト `state.set_oidc_admin_uid(session.uid, session.oidc_admin)` を呼ぶが、
  これは Cookie の主張をプロセス内集合へ反映しているだけで IdP へ問い合わせてはいない。
  IdP 側で管理者ロールを外しても**既存セッションは Cookie 期限 (既定 7 日) まで管理者のまま**。
  ソースのコメント「revoked admin is downgraded rather than retaining stale privileges」は実態と逆
  (降格されるのは再ログイン後のみ)。
- 推奨: コメントを実態に合わせて直したうえで、(a) 既定セッション期間を短くする、
  (b) admin 判定だけは Cookie を信用せず `admin_groups::resolver()` / NSS 側を毎回引く、
  (c) 剥奪時の運用手順として `FS_SESSION_GENERATION` の更新を明記する、のいずれか。

### B-3. `X-Forwarded-For` の先頭を信用しており試行回数上限を回避できる
- [ ] 未対応 (重要度: 中)
- 場所: [api/util.rs](../../apps/backend-rs/src/api/util.rs) `client_ip`
- 内容: `client_ip` は `x-forwarded-for` の**先頭**要素を採用する。Caddy は既定で受信済み XFF に
  実クライアント IP を**追記**する (`trusted_proxies` 未設定) ため、攻撃者が
  `X-Forwarded-For: <ランダム>` を付けると先頭は攻撃者の任意値になる。結果、共有リンク / 公開ページの
  パスワード試行に対する「クライアントあたり 10 回 / 5 分」の上限がリクエストごとに実質無効化される。
- 影響の限界: リンクあたり 200 回 / 5 分の上限は残るが、4 桁 PIN 相当は現実的な時間で破れる。
- 推奨: Caddy に `trusted_proxies` を設定して XFF を正規化するか、`client_ip` を
  XFF の**末尾**(直近プロキシが追記した実 IP) 採用に変更する。

### B-4. パスワード付き共有のメタデータがパスワード検証前に漏れる
- [ ] 未対応 (重要度: 中)
- 場所: [api/shares.rs](../../apps/backend-rs/src/api/shares.rs) `get_public_share_info` 1228、
  `serve_public_share_page` 1246
- 内容: 両者とも `load_public_share(&state, &token, None)` と headers を `None` で呼ぶため
  `ensure_share_cookie` を通らない。返る `PublicShareInfo` には
  **ファイル名 / サイズ / mtime / `file_uuid` / MIME / プレビュー URL** が含まれる。
  `serve_public_share_page` はさらにそれを OGP の `og:title` / `og:description` / `og:image` として
  HTML に埋めるので、リンクを SNS に貼っただけでクローラに拾われる。
- 推奨: パスワード付きの場合は `name` (または伏せ字) と `has_password` / `expires_at` のみ返し、
  `file_uuid` / `preview_url` / `size` / `mtime` はパスワード検証後に別途取得させる。
  `file_uuid` は他の内部 API のキーでもあるため露出は不要。

### B-11 / 8-3. 依存の脆弱性 (フロント既知脆弱性 + Rust 側は監査未実施)
- [ ] 未対応 (重要度: 低〜中)
- `pnpm audit --prod`: **critical 1 / high 57 / moderate 59 / low 7**。
  大半は build チェーンの推移依存 (postcss / browserslist / babel / glob / tar / brace-expansion) だが、
  **バンドルに乗る実行時依存**で更新が要るのは以下。

  | パッケージ | 導入版 | 要求版 | 備考 |
  | --- | --- | --- | --- |
  | `axios` | 1.13.6 | >= 1.18.0 | プロトタイプ汚染ガジェット系 high が複数。フロント全体で使用 |
  | `js-yaml` | 4.1.1 | >= 4.3.1 | 二次関数的 CPU 消費 |
  | `lodash-es` | 4.17.21 | >= 4.18.0 | `_.template` 経由のコード注入 |
  | `mermaid` | 11.15.0 | >= 11.16.1 | プロトタイプ汚染 (`securityLevel: 'strict'` なので影響は限定的) |
  | `dompurify` | 3.2.7 / 3.4.8 | >= 3.4.13 | monaco-editor 経由の推移依存 |
  | `engine.io` / `socket.io-parser` / `ws` | - | - | webtorrent 経由 |

- `cargo audit` は**未インストールで一度も走っていない**。目視で気になるもの:
  `sevenz-rust 0.6` (メンテ終了、`sevenz-rust2` へ移行推奨)、`bzip2 0.4`、`rand 0.8` 系。
- 推奨: 最低限 `axios` / `js-yaml` / `lodash-es` / `mermaid` を上げる。
  `cargo install cargo-audit && cargo audit` と `pnpm audit --prod` を `scripts/` に入れ、
  CI かリリース前チェックで回す。

### B-6. プレビュー機能がユーザーのファイル内容を外部サービスへ送る
- [ ] 未対応 (重要度: 中 / 情報流出)
- 場所:
  - [GrowiMarkdownPreview.tsx:45](../../apps/frontend-web/src/components/Markdown/GrowiMarkdownPreview.tsx#L45)
    `DEFAULT_PLANTUML_SERVER_URL = 'https://www.plantuml.com/plantuml/svg/'` —
    Markdown 中の PlantUML ブロックの**ソースをエンコードして公開サーバへ GET**。
    `VITE_PLANTUML_SERVER_URL` で差し替え可能だが既定が外部。
  - [DrawioPreview.tsx:115](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/DrawioPreview.tsx#L115)
    `https://embed.diagrams.net/` の iframe に図の XML を `postMessage` で渡す。
  - [MediaInfoSheet.tsx:457](../../apps/frontend-web/src/components/FileExplorer/MediaInfoSheet.tsx#L457)
    写真の GPS 座標を外部の OpenStreetMap 埋め込みへ渡す。
- 推奨: 自ホスト構成 (PlantUML サーバをコンテナで同梱 / drawio セルフホスト) を既定にするか、
  設定で外部送信を明示的に opt-in にする。少なくとも設定画面に「外部送信が発生する機能」として明記する。

### B-7. `whisper_service` の内部トークン比較だけ非定数時間
- [ ] 未対応 (重要度: 低 / 1 行)
- 場所: [workers/whisper_service.rs:44](../../apps/backend-rs/src/workers/whisper_service.rs#L44) `if provided != expected`
- 内容: 他は全て `constant_time_eq` (Rust) / `hmac.compare_digest` (Python) に揃っているのにここだけ素の `!=`。
  トークン未設定時は 503 で fail-closed なのは正しい。
- 推奨: `crate::common::util::constant_time_eq` に置き換える。

### B-9. ai-worker の `/api/ai/status` だけトークン不要
- [ ] 未対応 (重要度: 低 / 1 行)
- 場所: [apps/ai-worker/main.py](../../apps/ai-worker/main.py) — 6 ルート中 `GET /api/ai/status` のみ
  `require_internal_token` を呼んでいない。
- 内容: AI ゲートウェイ (Caddy) が全パスでトークンを検証するので実運用では露出しないが、
  多層防御としては他 5 ルートと揃えるべき。

### B-8. OIDC に PKCE がない
- [ ] 未対応 (重要度: 低)
- 場所: [api/auth.rs](../../apps/backend-rs/src/api/auth.rs) `login_handler` 411-414
- 内容: `CsrfToken::new_random` と `Nonce` は使っているが `set_pkce_challenge` / `PkceCodeVerifier` がない。
  confidential client (client_secret あり) なので必須ではないが、認可コード横取りへの多層防御として推奨。

### B-10. `sandbox` なしの iframe が 8 箇所
- [ ] 未対応 (重要度: 低)
- 内容: 18 箇所中 10 箇所は `sandbox` 付き。無いのは以下。

  | 箇所 | 中身 | 評価 |
  | --- | --- | --- |
  | `FullPreviewOverlay.tsx:3667,3684` | `/emulator.html?rom=...` (EmulatorJS) | 同一オリジンで大きな JS を走らせる。ROM はデータなので直接の XSS ではない |
  | `EmbeddedImagePreview.tsx:158` / `AiPdfPreview.tsx:96` | ユーザーの PDF | ブラウザ内蔵 PDF ビューアは別途サンドボックス済み |
  | `MediaInfoSheet.tsx:457` / `DrawioPreview.tsx:115` | 外部サイト | B-6 参照 |
  | `DocumentPreview.tsx:117` / `ScratchPreview.tsx:281` | Collabora / 同梱 scratch-gui | 機能上サンドボックス不可 |

- 補足: サーバ側の `Content-Security-Policy: sandbox` は
  `image/svg+xml` / `text/html` / `application/xhtml+xml` / `text/xml` / `application/xml` のみに付く。
  それ以外の MIME で active content を仕込む余地がないか、`media_types.rs` の拡張追加時に
  セットで確認する運用が要る。

### 9-3. OIDC の admin 判定が検証済みクレームを使っていない
- [ ] 未対応 (重要度: 低 / **実害なしと再評価済み**)
- 場所: [api/auth.rs:431](../../apps/backend-rs/src/api/auth.rs#L431) `has_oidc_admin_role` / `decode_jwt_payload`
- 内容: 直前に `id_token.claims()` で署名検証したのに、同じトークンを手で base64 デコードし直している。
  09-07 の再検証では、呼び出し (`auth.rs:644`) の直前に
  `id_token.claims(&client.id_token_verifier(), &nonce)` で署名と nonce を検証済みの同一トークンを渡しており、
  値は IdP のトークンエンドポイントから TLS で受け取ったもの。Cookie 由来の `rag_id_token` に対しては
  呼ばれていない (grep 済み、呼び出しは 1 箇所のみ) ため**実害はない**。
- 推奨: 可読性の問題として、`openidconnect` の `AdditionalClaims` に `groups` / `roles` を型付けすれば
  約 40 行が消え、検証済みの値だけを使う形になる。優先度は低い。

---

## B. 実機確認が残っている修正 (09-06 で修正済み / 動作未検証)

- [ ] **5-8** WOPI ハンドラの共有 (`share_`) 経路 — パスワード付き共有を Collabora で開く / 長時間編集の保存
- [ ] **7-1** X3D プレビューの iframe sandbox 化 — 外部テクスチャ付き X3D で表示確認
- [ ] **8-4 / 8-5** systemd ハードニング / Caddy セキュリティヘッダ —
      次回 `async-setup.sh` 実行後にサービス起動と Caddy の検証
- [ ] **5-5** セッション Cookie の期限・世代 — デプロイ直後の全員再ログインを確認
- 運用メモ: 新しい秘密 `FS_SHARE_COOKIE_SECRET` は次回セットアップで自動生成される。
  それまでは共有 / 公開ページのパスワード Cookie がバックエンド再起動で失効する (WARN ログで通知)。

---

## C. バックエンド構造・リファクタリング

### 3-3. SQLite が全ストアで `Mutex<Connection>` の単一接続
- [ ] 未対応
- 場所: `stores/*.rs` (5 ストア)
- 内容: WAL を有効にしているのに読み取りの並列性を捨てている。
- 推奨: 読み取り専用接続プール + 書き込み 1 本への移行。

### 3-4 / 9-6. `lock().unwrap()` が 196 箇所
- [ ] 未対応
- 内容: どこか 1 スレッドがロック保持中にパニックすると以後全リクエストがパニックの連鎖になる。
  内訳は `photo_store.rs` 62 / `task_queue_store.rs` 19 が大半。
- 推奨: `parking_lot::Mutex` (ポイズニングなし) への切り替えが最も安価。上記 2 ファイルから着手。

### 3-5 / 9-4. ロギングが手書き JSON の `eprintln!` / `println!` (計 392 箇所)
- [ ] 未対応
- 内容: `tracing` を依存に入れつつ利用は 7 箇所。`tracing-subscriber` の JSON フォーマッタに寄せれば
  手書きの `serde_json::json!({"level": ...})` を全廃できる。
  `system.rs` / `main.rs` に残る `println!` デバッグ出力もこれで解消する。

### 3-6. 巨大ファイル・巨大関数
- [ ] 未対応
- `rag_index_worker.rs` 6321 行 (`run()` 374 行)、`photo_store.rs` 5824 行、`photos.rs` 5347 行、
  `main.rs` の `main()` 605 行。clippy の `too_many_arguments` 34 件もこれに由来。
- `photos.rs` は assets / people / albums / similarity / places に分割可能。

### 3-7. 環境変数の直接読み取りが 150 箇所
- [ ] 未対応
- 内容: `QDRANT_URL` / `FS_INTERNAL_API_TOKEN` などを複数箇所で個別に `std::env::var`。
- 推奨: 起動時に 1 回パースして `ApiState` に載せる。

---

## D. フロントエンド構造

### 3-9. 自動テストが 0 件
- [ ] 未対応
- `src/test/UtaformatixProcessorTest.ts` は手動スクリプト。バックエンドも 159 テスト / 75k 行と薄い。

### 3-10. `any` 202 箇所、ESLint 主要ルールが全て `warn`
- [ ] 未対応
- 場所: [eslint.config.js](../../apps/frontend-web/eslint.config.js)
- 内容: `no-explicit-any` / `exhaustive-deps` / `set-state-in-effect` が警告扱いなので
  `pnpm lint` は実質何も止めない。

### 3-11. 巨大コンポーネント
- [ ] 未対応
- `FullPreviewOverlay.tsx` 3848 行 (useState 34 / useEffect 34 / useRef 40)、
  `PhotoExplorer.tsx` (useState 50)、`FileExplorer.tsx` (useState 50 / useRef 42)。
- 推奨: `useReducer` かカスタムフックへの分割。

### 3-12. API クライアント層がない
- [ ] 未対応
- 生の `fetch('/api/...')` が各コンポーネントに散在し、エラー処理・401 時のリダイレクト・型付けが揃っていない。

### 7-2. TSX ライブプレビューが esm.sh から React を読み込む
- [ ] 未対応 (重要度: 低)
- 場所: [TextEditor.tsx:269](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/TextEditor.tsx#L269)
- 内容: sandbox iframe 内なので権限面は問題ないが、外部 CDN 依存でオフライン環境では動かず、
  `public/libs` へベンダリングする方針とも不一致。React / react-dom の ESM ブラウザビルドは
  node_modules に含まれないため、esm.sh 相当のバンドル生成が必要 (LXD 内で実行するスクリプトとして)。
- 推奨: `react` / `react-dom` / `lucide-react` の ESM ビルドを `public/libs/` に置き importmap をそこへ向ける。

---

## E. リポジトリ・デプロイ衛生

### 4-1. 約 362MB のバイナリ資産が git 追跡下
- [ ] 未対応
- `apps/frontend-web/public/emulatorjs` 296MB を含む。ネイティブスタックを
  GitHub Releases + HF 配布に移した方針と矛盾。同じ配布経路か `public/libs` 同様の
  ベンダリングスクリプトへ。履歴からの除去は force push が必要なため要相談。

### 4-3. `git-update.sh` が無条件に `git add . && git commit -m "update"`
- [ ] 未対応 (運用判断)
- 内容: 不要ファイルや秘密が混入しやすい。直近 5 コミット中 3 件が "update"。
  8-1 (SearXNG 設定) のような「生成物が追跡されている」ケースと組み合わさると秘密混入が確実に起きる。

### 4-4. `async-setup.sh` が 142KB・133 関数・39 ヒアドキュメント
- [ ] 未対応
- 内容: シェルと Python が 1 ファイルに混在しテスト不能。
- 推奨: 埋め込み Python を `scripts/` に独立ファイルとして出すだけでも大きく改善。
  `curl | sh` は rustup と ollama の 2 箇所 (公式手順どおりだがバージョン固定なし)。

### 8-2. Python 依存が完全未固定
- [ ] 未対応 (重要度: 低)
- 場所: [requirements.txt](../../apps/ai-worker/requirements.txt)
- 内容: 全 14 パッケージにバージョン指定がない。torch / torchvision / onnxruntime の組み合わせ問題は
  既に運用で踏んでいる (Pascal 機の venv 再構築)。
- 推奨: `pip-compile` で `requirements.lock` を生成しハッシュ固定。
  `install_worker_requirements.py` は既に index を切り替えているので、lock を index 別に 2 本持つ
  (cu126 / cpu の 2 index で `pip-compile` を回せる環境が必要)。
