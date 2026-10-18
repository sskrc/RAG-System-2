# セットアップの小さな直し: 設定は TOML だけ、待ち受けのアドレスは必須、dev のユニットの一覧は 1 つ (段 O1、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 O1 (AR-113・AR-98・AR-112・AR-99)。前の段: `architecture-review-api-routes-2026-10-18.md` (W12)。

`async-setup.sh` には、確かめられないまま残る経路と、特定のホストの値が残っていた。

- **設定の形式が 2 系統あった** (AR-113)。TOML が無く `.env` があると `.env` を読み、dev の `.env` の分岐は、追跡されておらず履歴にも無い雛形 `rag-deploy.env.example` を写そうとして止まった。dev の既定の 9 キーは TOML 版と `.env` 版に写しがあり、秘密の置き場所も形式で分かれ、両方あるときの移し替えの処理まであった。
- **待ち受けのアドレスの既定が、開発者のホストの Tailscale のアドレス (100.89.33.65) だった** (AR-99)。設定に書かずに流すと、存在しないアドレスで LXD の proxy を立てようとし、公開の URL もそのアドレスを基にした。同じアドレスが設定の表・dev の既定・テンプレート・docs/setup.md・計測のスクリプト・モバイルのアプリの入力欄の例にあった。
- **dev のユニットの一覧が 4 か所にあった** (AR-98)。木を付け替える前に止める一覧 (2 か所) には埋め込みのサーバー (`rag-llama-embedding`) と変換器のソケットが無く、有効にして起動し直す一覧 (2 か所) にはあった。
- **完了の表示が管理者の名前を `akadmin` と書いていた** (AR-112)。`AUTHENTIK_BOOTSTRAP_USERNAME` を変えても、表示は変わらなかった。

## 変えたこと

- **設定は TOML だけ**。引数で渡す設定も `.toml` でなければ止める。`.env` の読み込み・dev の `.env` の分岐・`rag-deploy.env.example` を探す分岐・両方あるときの検査と秘密の移し替え (`check_single_config_format`)・`.env` の行を書く関数 (`read_env_value`・`upsert_env`) を消した。秘密は常に設定の隣の `<設定名>.secrets.env`。
- **`PUBLIC_BIND_ADDRESS` は必須** (設定の表の新しい印 `!required`、`settings` の表示は「(必須)」)。無ければ `source_config` がどこに何を書くかを示して止まる。公開の URL の既定は、このアドレスとポートから作る (`http://$PUBLIC_BIND_ADDRESS:$APP_SERVICE_PORT`)。テンプレートは `PUBLIC_BIND_ADDRESS = ""` を書き、URL の例は前に置くプロキシの `https://` にした。dev の設定を作るときは、本番の設定のアドレスか `DEV_PUBLIC_BIND_ADDRESS` を使い、どちらにも無ければ止める。
  - 計測のスクリプト (`scripts/mobile-density-measure.mjs`) は、計るときに `--base` を求める (比べるだけの `--diff` には要らない)。モバイルのアプリの入力欄の例は、私的なアドレスの例 (`192.168.1.10`) にした。docs/setup.md の Tailscale の例は `<PUBLIC_BIND_ADDRESS>` にした。
- **dev のユニットは `dev_app_units` の 1 つ** (変換器のソケット・埋め込みのサーバー・バックエンド・インデックスワーカー・Vite)。止めるとき (AI サービスのユニットと合わせて)、有効にするとき、起動し直すときに、同じ一覧を使う。コンテナの中のスクリプトには `RAG_DEV_UNITS` で渡す。
- 完了の表示の管理者の名前は `AUTHENTIK_BOOTSTRAP_USERNAME`。
- 設定の表の検査の許可リストを今のファイルに合わせた: 段 J で移った `whisper_service` (ディレクトリ) と ffmpeg の実行枠 (`common/arbiter/media.rs`) の `@reads-file` を直し、段 L12 で消えた `AI_WORKER_SERVICE_PORT`・`WHISPER_SERVICE_PORT` の行を消した (検査は前から、無いパスで落ちていた)。
- `docs/settings-reference.toml` を作り直した。

## 残したもの

- dev の系統そのもの (venv と pnpm の作り方の写し、`DEV_MODE` の分岐) は段 O7。補助のサービスのポートの直書きは段 O4。
- コンテナに値を渡す内部の env ファイル (`/root/rag-dev.env`) と、各サービスの env ファイルは、設定の形式とは別の物なのでそのまま。

## 運用で変わること

- 既存の `rag-deploy.toml`・`rag-dev.toml` に `PUBLIC_BIND_ADDRESS` が無ければ、次のセットアップは止まる。手元の `rag-dev.toml` は既定の値に頼っていたので、同じ値 (`100.89.33.65`) を書いた。同じファイルにあった、10-17 に消えた設定 `OLLAMA_CHAT_MODEL` (値は既定と同じ `gemma4:e4b`) もコメントにした (残っていると、設定の読み込みが未知のキーで止まる)。

## 確かめたこと

- `bash -n` (ホストの側とコンテナの側のヒアドキュメント)・設定の表の検査 (`scripts/check-settings-registry.sh`、全部 OK)・`scripts/check-proxy-routes.sh`・`docs/settings-reference.toml` の一致が通った。
- バックエンドの、セットアップのスクリプトを読む試験 (`setup_script` の 22 件と設定の表の試験) が通った。
- 設定を読む部分を、テンプレートを写した一時のディレクトリで動かした: `PUBLIC_BIND_ADDRESS = ""` では案内を出して止まり、`"127.0.0.1"` では公開の URL が `http://127.0.0.1:28080`・`http://127.0.0.1:29000` になり、既定値として数えられる。dev の設定を作る部分は、アドレスが無ければ止まって作りかけを残さず、`DEV_PUBLIC_BIND_ADDRESS` を渡すとその値で作る。`.env` を渡すと止まる。手元の `rag-dev.toml` は今の設定の表で読める。
