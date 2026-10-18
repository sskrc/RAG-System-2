# AppContext を作り、ワーカーが api を参照しないようにした (段 H7b、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 H7 (AR-5、AR-6 の一部)。前の段: `architecture-review-layering-2026-10-17.md` (層の検査)。

`ApiState` (25 の欄) が実質のサービスコンテナで、ワーカー・チャット・サービスの部品がこれを丸ごと受け取っていた。サムネイルの生成と写真の派生物はハンドラのモジュール (`api/files.rs`・`api/photos/preview.rs`) にあり、呼ぶのはワーカーだけだった。

## 変えたこと

- `services::context::AppContext`: 下の層の共有の部品をまとめた。ストア (木・SystemStore・設定・メディアのメタデータ・写真・チャット・セッション・共有のアップロード)、FileOps、プール、ディレクトリ、管理者の判定、マウントポイント、HTTP クライアント 2 本、イベントの送り口、監査の段階、写真の検索の再作成の送り口。`is_admin_uid`・`set_oidc_admin_uid` もここへ。
  - `ApiState` は `app: Arc<AppContext>` と、HTTP の層とそれが始めるジョブだけが持つもの (タスクキュー・変換と高解像度化のマネージャ・共同編集・Cookie の鍵・内部トークン・WOPI の鍵・ブランディング・起動時のベンチマーク) を持ち、`Deref<Target = AppContext>` で下の部品を見せる。ハンドラの `state.metadata` などはそのまま書け、`&AppContext` を受ける関数に `&state` を渡せる。
  - 常に空だった `admin_uids` (静的な管理者の指定は意図して無効) を消した。管理者は `AdminResolver` だけが決める。
  - 試験の状態でディレクトリを差し替えるのは `test_support::set_directory`。
- サムネイルの生成 (`generate_thumbnail_data`・`is_thumbnail_supported_ext`・ffmpeg と ImageMagick の呼び出し・動画のポスター) を `api/files.rs` から `common::thumbnail_maker` へ。依存は common だけ。ffmpeg の番人 (別のツールの `-i` と同じファイルで ffmpeg を組まない) に合わせて、JxrDecApp を使う `common::thumbnail` とは分けた。
- 写真の派生物 (プレビュー・HEIC の高画質・顔のサムネイル、キャッシュのパス・ロック・世代、動画のプレビューの引数) を `api/photos/preview.rs` から `services::photo_derivatives` へ。HTTP で返す部分 (`serve_preview_file`・`serve_asset_preview`) と、設定の変更でキャッシュを捨てて知らせる `invalidate_photo_derivatives` は api に残した。
- 写真の検索の再作成の依頼 (`PhotoSearchIndexJob`・`TextScope`・`enqueue`・ファイルの文書の作り直し `enqueue_text_of_file`) を `services::photo_search_jobs` へ。ワーカーは `ApiState` ではなく `Arc<AppContext>` を受ける。
- ACL の部品 (`check_visible`・`check_writable`・`seen_only_through_descendants`・新しいフォルダとコピーの長さの検査) を `api::util` から `services::access` へ。HTTP の答えに変えるもの (`write_denial`・`authorize_unlink`・`authorize_entry_below`) は api に残し、チャットは `Policy::authorize_unlink` を直接呼ぶ。
- アプリの設定の解決 (`resolve_app_config`) を `ConfigStore::app_config()` (保存した設定を env の設定に重ねる) と `AppConfig::from_env`・`AppConfig::overlay` にした。18 か所の呼び手が同じ口を使う。
- そのほか: 利用者の主グループ (`common::directory_accounts::primary_gid`)、保存した文字起こしの読み方 (`stores::media_metadata::transcription_payload`)、チャットの作業ディレクトリ名 (`ai_chat::CHAT_WORK_KIND`) を、それぞれの持ち主へ。
- 層の検査の `NOT_YET` から、ワーカー 4 つとチャットの 4 ファイル (media・operations・provider・status_payload) が外れた。残りはチャットのハンドラと写真の検索 (H7c・H7d)、`api/mod.rs` の bootstrap (H7e)。

## 確かめたこと

- 全体の試験 (Rust 1516 件)・clippy・バイナリの check・層の検査が通った。AI のクライアントの番人は、クライアントを持つ `services/context.rs` を登録した。
- dev: バックエンドとインデックスワーカーが起動し、写真の検索のインデックスのワーカーも始まった。写真の検索・プレビュー (webm)・サムネイル (webp)・人・summary・設定 (`/config`・公開の shell)・`/ai/status`・システムの統計が 200。
