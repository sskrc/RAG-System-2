# 監査 段 20: 利用者向け文書 (2026-10-05)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/done/project-audit-fixes-remaining-2026-09-28.md) の段 20。
調査: [project-audit-2026-09-25.md](../research/done/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## 進め方

利用者向けの文書 (ai-features.md・architecture.md・frontend-preview.md・AI_Chat.md・setup.md・sharing.md) の文を、抜き取りではなく 1 文ずつ今の実装と突き合わせた。数・名前・既定値・経路はコード (Rust / Python / フロント / async-setup.sh の設定表とユニット) の該当箇所を見て決め、確かめられない文は書かなかった。照合は文書ごとに主張の表 (文書の行・主張・合否・根拠のファイルと行) を作って行い (ai-features.md は 128 の主張のうち 38 件が違うか一部だけ合っていた)、違っていた文だけを書き直した。

## PA-298 (low): ai-features.md の「複数エンドポイント」が廃止済みのカンマ区切りの設定を案内している

`ollama_base_url` / `ai_worker_urls` / `AI_WORKER_URLS` はどれも実装に無く、スロットの番号でエンドポイントを選ぶ仕組みも無い (GPU 同時実行数の定数は未使用)。今はエンドポイント表の行とグループで決まる。

| 何を変えたか | どこ |
| --- | --- |
| 節を「複数のエンドポイント」として書き直した: 増やすのは表の行。表が空なら `OLLAMA_BASE_URL` など 5 つの URL から `gpu1` の表を作る。チャットは `model_id` → `chat_default` → 最初の LLM 行で、スロットは取らず優先クレームを立てる。索引のステージは届く (5 秒の確認を 30 秒覚える)・ビジョン対応の行のうち、ほかのサービスが少ないグループから空いたスロットを取り、バッチの件数を届くグループの数で割る。どこにも届かなければ 60 秒後にキューへ戻す。顔・画像埋め込みは表の順に空いた行 | `docs/ai-features.md` |
| 同じ文書のバッチの説明 (「キュー単位で 1 つずつ」「GPU 枚数分」) を、ステージごとにグループのスロットを取り、別のグループのステージは同時に進む形に直した。`tasks:rag_delete` / `tasks:rag_repath` を表に足した | 同上 |

## PA-299 (low): AI_Chat.md が実装に無い設定を既定値つきで案内している

8 つの名前 (`AI_AGENT_NATIVE_TOOLS`・`AI_AGENT_STREAM_PROGRESS_TEXT`・`AI_AGENT_STREAM_TOKEN_CHARS`・`AI_AGENT_RAW_TEXT_CHARS`・`AI_FILE_TOOL_MAX_READ_BYTES`・`AI_EDIT_TOOL_MAX_WRITE_BYTES`・`AI_YTDLP_INFO_TIMEOUT_SECONDS`・`AI_YTDLP_TIMEOUT_SECONDS`) はどこにも読まれていなかった。

| 何を変えたか | どこ |
| --- | --- |
| 実装のとおりに書き直した: Tool は常に native tool calling (JSON への切り替えは無い)、本文は `draft_token` で流してツールを呼んだステップは `assistant_text` で外す、SSE はチャンク 1 つが 1 イベント、Tool 結果は 24,000 文字 (`error` / `hint` は 4,000) で切る (固定)、読み取りの上限は `AI_READ_TOOL_MAX_FILE_BYTES` (16 MiB)、`write_file` の `content` に上限は無い (上書きする既存のファイルは `AI_EDIT_TOOL_MAX_FILE_BYTES` まで)、yt-dlp に時間の上限は無い | `docs/AI_Chat.md` |
| 同じ箇所の、実装と違う文も直した: 1 回の応答の `tool_calls` は 1 件ではなく全部を順に実行する (確認待ちで打ち切り)、`AI_AGENT_MAX_STEPS` は 0 以下で無制限、`max_chars` に 16000 の上限は無い、`TEXT_EXTENSIONS` ではなく `is_text_extension`、yt-dlp の確認待ちに載るのは先頭の 1 件だけ、場面の足切りは `min(max(0.06, 中央値×2), 0.12)`、仮置きの掃除は 1 時間ごとにも走る、画像は 64 MiB と直接添付の上限の大きい方を超えるとエラー、`AI_EDIT_BACKUP_MAX_FILE_BYTES` (100 MiB) | 同上 |
| 文書の設定名の検査の許可リストから、この 8 つと `AI_WORKER_URLS` (PA-298) の `@doc-stale` の行を消した | `scripts/settings-registry-allow.txt` |

## PA-300 (low): setup.md の systemd ユニットの表に無いユニットが載り、実際のユニットが載っていない

| 何を変えたか | どこ |
| --- | --- |
| `rag-ai-worker.service` (セットアップは消すだけ) を外し、rag-yomitoku / rag-face / rag-clip (8601〜8603、`INSTALL_AI_*`)・rag-whisper (8604)・rag-ytdlp-update.timer・sssd / smbd を足した。rag-llama-embedding は `llama-native-launcher` が起動すること、Ollama のユニットはインストーラが作りセットアップは drop-in だけを書くこと、AI ノードで置くユニットを書いた | `docs/setup.md` |
| 同じ文書のコンテナ内の手順を直した (CUDA toolkit は入れない (no-op)、bootstrap に yt-dlp・秘密の写し・compose、workers の並列ジョブにバックエンドのビルド・AI サービス・Real-ESRGAN・Ollama と Samba) | 同上 |

## PA-301 (low): sharing.md / frontend-preview.md が tsx を Web ページとして公開できると書く

公開した `.tsx` は変換されず、`application/octet-stream` (nosniff) で配信されてダウンロードになる。

| 何を変えたか | どこ |
| --- | --- |
| 公開できるのは `html` / `htm` とディレクトリと書き、`.tsx` は公開ではページにならないことを書いた。あわせて、書き込み権限が要ること・パスワードと有効期限・ディレクトリの index と一覧・HTML のサンドボックスを書いた | `docs/sharing.md`、`docs/frontend-preview.md` |

フロントの公開メニューは今も `.tsx` に出る (`isWebPublishable`)。文書の項目なので、ここでは直していない。

## PA-304 (low): architecture.md / ai-features.md / frontend-preview.md の数値と名前が古い

| 何を変えたか | どこ |
| --- | --- |
| ai-features.md: clip の既定のモデル (SigLIP 2)、OCR などがサービスの中で 1 件ずつ (encode-text は別)、`openai` 行の `context_length` と鍵の既定、グループの既定 (`gpu1` / `cloud`) と降ろす範囲、文字起こしは常駐の whisper-server (whisper-cli は予備)、動画は字幕トラックが先、キーフレームは毎秒 2 枚まで、Ollama のアンロードの確認は 1 秒おきに 30 回、チャットの待ちは最大 60 秒、チャンクは見出しを見ず 3 行重ねてコードは関数で区切りファイル名は metadata のユニットだけ、埋め込みは常駐の llama-server (6900、CLI は予備)、ai-worker は 3 つのプロセスで設定は `worker-config` の 4 つのスイッチだけが再起動なしで効く、アイドル 600 秒の再起動、写真のタブ (アルバム・場所)、動画のプレビューは WebM だけ、JSON プロンプト方式は無い、管理画面の文言、llama.cpp の順 (CUDA → OpenVINO → Vulkan → CPU)、`AI_OCR_DEVICE` の値、ベンチマークの対象・表示・`RAG_STARTUP_BENCHMARKS` | `docs/ai-features.md` |
| architecture.md: ai-worker の 3 サービス、whisper_service・llama-native-launcher・Ollama・mobile-app をコンポーネントに足し、Caddy の `/api/fs` の書き換えと遮断とヘッダの除去、photos から「写真ルート」を外しアルバムなどを足し、media-jobs、SSE は system・tasks・logs だけ、GPU の排他は `rag_index=gpu,photo_index=gpu` ではなくエンドポイントのグループ、AI ノードはもうある、サムネイルの各経路、ffmpeg_worker の「同時実行 2」を実行枠 `FS_MEDIA_JOB_SLOTS` に、メタデータのワーカーは画像と動画だけ、ミラーのワーカーの中身、rag_event / rag_reconcile、whisper-server、呼ぶコマンド (heif-thumbnailer・7z・smbpasswd、Real-ESRGAN の置き場)、内部トークンを受け付ける条件、管理者の判定と無認証の uid、WOPI は HS256、FUSE のベンチマークは動いていない、AI のベンチマークの対象、`/ai/status` の経路と中身 | `docs/architecture.md` |
| frontend-preview.md: 選ばれかたに「再生できない音声」の段を足し、動画の拡張子 63 種がレジストリより先に取るため `ts` `swf` `dv` と音声だけの `webm` も動画プレイヤーで開くことを書いた。拡張子の一覧と数 (動画 63・音声 56・テキスト約 100・モデル約 70・トラッカー 27・Office 34・ROM 17・3D 16、アーカイブに tbz2 / bz2)、PDF はブラウザのビューア、`.csv` は Collabora (表は中身から判定したときだけ)、DICOM にツールは無い、Scratch は公式の scratch-gui、フォントは 12〜32 px、アーカイブから 1 つずつ取り出す操作は無い、MusicXML のタブ、MMD はドロップ、vCard の住所はリンクでない、字幕の話者名は ASS / SSA だけ、ピア数は表示しない、派生プレビューは WebM だけ、共有の書き込みとフォトモードはフォルダだけ。文書に無かったビューア (Outlook msg・gzip・foliate-js の電子書籍・DjVu・Excalidraw・plist・HAR・MHTML・Mermaid / PlantUML・KiCad / EAGLE / xschem・GDSII・Vensim・bval / bvec・traceevents・Gaussian cube・HLS) を足した | `docs/frontend-preview.md` |

### 確認

- 文書の 1 文ごとに、コードの該当箇所 (ファイルと行) を見て合っているかを決めた。照合は文書ごとに読み取り専用の調査役に表を作らせ、直す文の根拠 (既定値・定数・経路・ユニット) はこちらでもう一度コードを開いて確かめた (例: `MODEL_QUEUES`・`UNREACHABLE_RELEASE_DELAY_SECONDS = 60`・`REACHABILITY_TTL`・`wait_for_gpu_slots` の 120 × 0.5 秒・`configured_slot_count`・`native_binaries.rs` の候補の順・`pages.rs` の 401 / 410 / index・`content_type_for_name` に tsx が無いこと・`write_systemd_services` のユニット)。
- `scripts/check-settings-registry.sh`: (a)〜(c)・(e)・(f) とも OK (`@doc-stale` を消した後も、文書が案内する設定名はすべて表か許可リストにある)。
- リンク先の見出し (`setup.md#ai-専用ノード-ai-サービスの分離ホスティング`・`ai-features.md#エンドポイントとグループ`・`sharing.md#smb-ネットワーク共有`・`sharing.md#web-公開-pages`) が実在することを確かめた。

## PA-303 (low): 使われていない雛形と、生成する SSSD の設定の証明書検証 (2026-10-06)

README と setup.md が設定の雛形として案内していた `sssd-config/sssd.conf` と `authentik-config/bootstrap.yaml` は、セットアップのどこからも読まれていなかった。実際の設定は async-setup.sh の `configure_sssd` (heredoc で `/etc/sssd/sssd.conf` を書く) と `configure_authentik` (Authentik の API を呼ぶ) が作る。雛形の sssd.conf は証明書の検証を `demand` に強めていたが、生成される設定は `ldap_tls_reqcert = never` のままだった。

- **雛形を消した**: `sssd-config/` と `authentik-config/` を消し、README のリポジトリ構成の 2 行と、setup.md・architecture.md のリンクを、生成する関数 (setup.md の「認証の自動設定」) に向け直した。
- **生成する設定を `demand` にした**: `ldap_tls_reqcert` は TLS のセッションでだけ効く (sssd-ldap(5))。既定の `ldap://127.0.0.1:389` (StartTLS 無し) では効かないので、既定の構成の動作は変わらない。`ldaps://` のときは、`never` だと偽の証明書でも受け入れていた。`demand` は sssd の既定値 (`hard`) でもある。同じ URI に接続する backend の LDAP クライアント (WebDAV の Basic 認証。ldap3 + rustls + OS の信頼ストア) は前から証明書を検証していたので、2 つのクライアントの判断がそろう。
- **平文の `ldap://` をループバックに限った**: `SSSD_LDAP_URI` には SSSD の bind パスワードと、WebDAV の認証で backend が bind する利用者のパスワードが送られる。セットアップの設定の読み込みで、`ldaps://` でもループバック (`localhost`・`127.x.x.x`・`[::1]`) の `ldap://` でもない値は止める。設定表の説明と setup.md に、`ldaps://` にすることと、自己署名の証明書なら CA をコンテナの信頼ストアに入れることを書いた。

### 確認 (PA-303)

- dev のコンテナで `ldapwhoami` (匿名、読むだけ) を `LDAPTLS_REQCERT=demand` で試した。平文の `ldap://127.0.0.1:389` は接続でき、断られたのは匿名の bind が許されていないため (エラー 50) だった。StartTLS を強制すると、アウトポストの自己署名の証明書で検証に失敗した (`never` ならこれを受け入れる)。
- 生成する heredoc を仮の値で展開した sssd.conf を ini として読み、`reqcert = demand`・StartTLS 無し・URI を確かめた (コンテナに `sssctl` は無い)。
- URI の判定を 13 の値で確かめた (通す: `ldap://127.0.0.1:389`・`ldap://localhost/`・`ldap://[::1]:389`・`ldaps://` の 2 つ ほか。止める: `ldap://10.0.0.5:389`・`ldap://127.evil.com:389`・`ldap://ldap.example.com`・`ldapi://`・空 ほか)。
- CI と同じ検査: `bash -n` (ホスト側とコンテナ側の heredoc)・`scripts/check-settings-registry.sh`・`docs/settings-reference.toml` が設定表と一致すること。
- 使い捨ての LXD コンテナでの新規セットアップと再セットアップは通していない。変わったのは、ホスト側の URI の判定 (上で確かめた) と、生成する sssd.conf の 1 行と注記だけ。
