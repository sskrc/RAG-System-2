# 実機確認が残っている修正

> 2026-10-26: 実機での確認は問題ないものとして、この文書を done に移した (所有者の判断)。下の未チェックの項目は、確かめていないまま閉じている。

修正は入っているが、動作を実機で見ていないもの。コードの問題ではなく確認作業。

2026-10-13 に、常設の残課題表 remaining.md を廃止してこの文書に移した (本文は移しただけで、書き換えていない)。remaining.md の項目番号は、それまでのコードのコメントと過去の文書が指していた番号で、[docs/AI/README.md](../../README.md) の「remaining.md の廃止」に対応を書いた。

---

09-06 で修正したが動作を実機で見ていないもの。コードの問題ではなく**確認作業**。

- [ ] **5-8** WOPI ハンドラの共有 (`share_`) 経路 — パスワード付き共有を Collabora で開く / 長時間編集の保存
- [x] **8-4** systemd ハードニング — 次回 `async-setup.sh` 実行後にサービス起動を確認。2026-10-19 に dev で `./async-setup.sh --dev` を流し、今のユニット (`ProtectSystem=strict`・`PrivatePIDs=yes` など) でサービスが全部起動した ([architecture-review-setup-verify-2026-10-19.md](../../prs/architecture-review-setup-verify-2026-10-19.md))。止めるときに、インデックスワーカーと whisper が SIGTERM を受けずに 90 秒待つことが分かった ([pid-namespace-sigterm-2026-10-19.md](../done/pid-namespace-sigterm-2026-10-19.md))。
- [ ] **5-5** セッション Cookie の期限・世代 — デプロイ直後の全員再ログインを確認
- [ ] **ミラー同期** — 2 プール 1 グループの構成で FUSE 越しに `cp` し、両プールに同じ実体が
      できること / 片方を消しても読めること。ユニットテスト (`rebuild_worker`) は実ファイルで
      同期関数を確認済みだが、実マウントでのイベント発火は見ていない
- [ ] **SE-1〜SE-80 (2026-10-13)** 4 回目の精査の修正は、dev の rag-backend を再起動もデプロイもせず、`async-setup.sh` も流していないので、どれも実機では見ていない。確かめることは [security-review-fixes-2026-10-12.md](../../prs/security-review-fixes-2026-10-12.md) の各段の「次のセットアップで確かめること」にある (段 1 の sssd と nft と Caddyfile の `X-Rag-Proxy`、段 7 の Collabora の許可リスト、段 10 の共同編集と `vendor/yrs` を含むビルド、段 11 の `NETRON_CONTENT_SECURITY_POLICY` と Worker など)。2026-10-19 に dev で `./async-setup.sh --dev` を流し、rag-backend も入れ直した。サービスは全部起動したが、各段の確かめることは 1 つずつは見ていない。
- 運用メモ: 新しい秘密 `FS_SHARE_COOKIE_SECRET` は次回セットアップで自動生成される。
  それまでは共有 / 公開ページのパスワード Cookie がバックエンド再起動で失効する (WARN ログで通知)。
- [ ] **RAG の dense スコアの下限 (2026-10-13)** dev の rag-backend を再構築・再起動していないので、`search_rag` では見ていない。コーパスに無い話題を聞くと該当なしになること、本文の語を含む質問が従来どおり当たることを、次のデプロイの後に確かめる ([rag-dense-floor-2026-10-13.md](../../prs/rag-dense-floor-2026-10-13.md))。2026-10-19 に dev の rag-backend を入れ直したが、`search_rag` ではまだ見ていない。
- [ ] **巨大コンポーネントの分割 (2026-10-15)** dev では GET だけを通して、エクスプローラ・深いリンクと zip のプレビュー・写真・チャットの会話の切り替え・スマホの選択を確かめた ([giant-components-split-2026-10-15.md](../../prs/giant-components-split-2026-10-15.md) の「確認」)。次のものは模擬の API でだけ確かめ、dev では見ていない。
  - エクスプローラのファイル変更の流れと写真の流れが、HTTP エラーで切れても戻り、エクスプローラは戻ったら一覧を読み直す (dev でバックエンドを止めて切っていない)。
  - 書き込みを伴う操作: アップロード (ドロップ・選択・貼り付け)、Ctrl+C / Ctrl+V の複製、タッチのドラッグの移動、削除、チャットの承認のカードの実行と却下、断られた送信が入力欄に戻ること。
  - 共有フォルダの Home・End (dev で共有のリンクを開いていない)。
  - (全画面のプレビューの Ctrl+L のチャットで、モデルのメニューの Escape がメニューだけを閉じることは、2026-10-16 に dev で確かめた。[chat-model-switcher-timeout-2026-10-16.md](../../prs/chat-model-switcher-timeout-2026-10-16.md)。)
- [ ] **設計の監査の修正 (2026-10-16〜19)** 入れる手順 (セットアップ・`apply-config`・資産の送り・GPU のプローブ・uv の venv・dev の段) は、2026-10-19 に dev で流して確かめた ([architecture-review-setup-verify-2026-10-19.md](../../prs/architecture-review-setup-verify-2026-10-19.md))。次のものは、試験か模擬の画面でだけ確かめ、実機では見ていない。
  - AI ノード: rag-core だけを組むセットアップと、AI ノードを別に立てた構成の振り分け (Caddy の 1 ポート)。AI ノードの環境が無い ([architecture-review-workspace-2026-10-19.md](../../prs/architecture-review-workspace-2026-10-19.md)・[architecture-review-ai-worker-2026-10-18.md](../../prs/architecture-review-ai-worker-2026-10-18.md))。
  - Pascal の機械 (192.168.5.4) での cu126 の一覧 ([architecture-review-uv-lock-2026-10-19.md](../../prs/architecture-review-uv-lock-2026-10-19.md))。
  - 本物の Google Drive。偽の Drive と偽の資格情報でだけ試した ([architecture-review-drive-2026-10-17.md](../../prs/architecture-review-drive-2026-10-17.md)・[architecture-review-clients-2026-10-17.md](../../prs/architecture-review-clients-2026-10-17.md))。
  - モバイルの端末でのビルド (`flutter build apk`・Xcode) ([architecture-review-mobile-2026-10-19.md](../../prs/architecture-review-mobile-2026-10-19.md))。
  - セットアップの画面で、エンドポイントの鍵の欄に「設定済み」が出ること ([setup-endpoint-keys-and-e2e-drift-2026-10-19.md](../../prs/setup-endpoint-keys-and-e2e-drift-2026-10-19.md))。
  - 写真の実データ: Z1〜Z18・Z20・Z22。とくに Z3 (上書きアップロードで共有と公開ページが残る)・Z15 (共有のギャラリーの地図と監査)・Z20 (上書きした写真が前のキャプションで当たらない) ([architecture-review-real-harm-2026-10-16.md](../../prs/architecture-review-real-harm-2026-10-16.md))。
  - 画面:
    - チャットのツールの描き分け ([architecture-review-tool-spec-2026-10-18.md](../../prs/architecture-review-tool-spec-2026-10-18.md))
    - 利用者が待つジョブのダイアログとウィジェット ([architecture-review-user-jobs-2026-10-18.md](../../prs/architecture-review-user-jobs-2026-10-18.md))
    - 像が無いときのスイッチ ([architecture-review-install-switches-2026-10-17.md](../../prs/architecture-review-install-switches-2026-10-17.md))
    - サイドバーの要約と索引の名前 ([architecture-review-language-2026-10-17.md](../../prs/architecture-review-language-2026-10-17.md))
    - 顔検出を off にしたときの写真のインデックス ([architecture-review-ai-node-settings-2026-10-17.md](../../prs/architecture-review-ai-node-settings-2026-10-17.md))
  - ジョブとワーカー:
    - チャットのターンがバッチを止めて、また始めること ([architecture-review-arbiter-2026-10-17.md](../../prs/architecture-review-arbiter-2026-10-17.md))
    - 使い回しの印が段 2 まで届くこと ([architecture-review-stage-results-2026-10-17.md](../../prs/architecture-review-stage-results-2026-10-17.md))
    - チャットの yt-dlp の取り込みと run_code の保存 ([architecture-review-fileops-2026-10-17.md](../../prs/architecture-review-fileops-2026-10-17.md))
- 運用メモ (2026-10-19): dev は 127.0.0.1 で待ち受けている。確認のセットアップを、待ち受けだけをループバックにした写し (`rag-dev-verify.toml`) で流したためである。
  - 手元の `rag-dev.toml` は、認証なしのまま Tailscale のアドレスに出す設定で、セットアップの検査 (`ALLOW_NO_AUTH_REMOTE`) が止める。
  - Tailscale から使うには、認証を有効にするか、`ALLOW_NO_AUTH_REMOTE = true` を書く。どちらにするかは運用者が決める。
- [x] **死活の裏の巡回 (2026-10-18)** バックエンドの再起動を伴うので、ここに書く約束だった ([ai-liveness-polling-2026-10-16.md](../../plan/done/ai-liveness-polling-2026-10-16.md))。dev に入れて確かめた: 再起動の直後は全部「確認中」で、2 秒ほどで別ノードの 3 つ (落ちている機械) だけが停止になる。`/system/services` と `/ai/status` は落ちている行があっても 1 ms ほどで返る。チャットのメニューは応答しない 4 行に「応答なし」を付け、選べる。ダッシュボードの顔の行が顔のサービスの状態を出す。記録は [ai-liveness-polling-2026-10-18.md](../../prs/ai-liveness-polling-2026-10-18.md)。
- [x] **インラインスタイルの CSS Modules 化 (2026-10-14)** 2026-10-14 に dev (Vite の開発サーバーがリポジトリをそのまま配っているので、push した版がそのまま出ている) を実データのまま headless Chrome で開き、2 テーマで確かめた。エクスプローラ・写真の 6 つのタブと地図の範囲選択・写真を開いた画面と情報の面と顔のメニュー・チャット・ダッシュボード・操作ログ・設定・プレビュー 30 種 (動画と音声の文字起こしの面を含む)・スマホ幅の 6 画面で、`undefined` のクラス・横のはみ出し・移行に関わる console のエラーは 0 件、見た目の崩れも無かった。地図の外皮 (タイルのフィルター・54px のマーカー)、FontFace で読み込んだ書体、V86 の焦点の規則が自分の iframe だけに効くこと (全体の `iframe:focus` が無い) も計算済みスタイルで確かめた。見られなかったもの: V86 の仮想マシンの画面 (dev にある VHD は可変長で v86 が起動しない)、draw.io (外部の `embed.diagrams.net` が 403)、NES (dev にエミュレータの資材が無い)。手順と結果は [inline-style-to-css-modules-2026-10-14.md](../../prs/inline-style-to-css-modules-2026-10-14.md) の「dev での確認」。

## 次のデプロイ後に確かめること (2026-10-23〜24 の段)

[chat-features-2026-10-22.md](../../plan/done/chat-features-2026-10-22.md) の段で入れたもの。どれも試験と、`/api` を模擬した画面でだけ確かめた (共有の dev は読むだけで、バックエンドを差し替えていない)。dev に入れたあと、束ごとに次を見る。束は plan の「全体で決めたこと」の 1 の順。

**dev で確かめた (2026-10-24、`3b1ca9ca` のバックエンドを dev のコンテナに入れて、`rag-backend`・`rag-index-worker` を再起動した)**
([installed-services-get-their-rows-2026-10-24.md](../../prs/installed-services-get-their-rows-2026-10-24.md))。
dev に新しいバージョンを入れたあと、`rag-kokoro`・`rag-separator` は動いたが、以前に保存した表がその行を隠して、読み上げも分離も使えなかった。直したあとに次を確かめた。

- `GET /api/fs/config` の `ai_endpoints` に `kokoro`・`separator` の行が出る (`ai_services_declined` は空)。`GET /api/fs/config/ai-backends` の用途は、`speech`・`separation` が受けられる行を指す (`assigned: false`、既定の行)。
- `GET /api/fs/ai/speech/engine` は `available: true`、日本語の声 5 つ、クレジット (Kokoro-82M・Koniwa・SIWIS・UniDic)。
- `POST /api/fs/ai/speech` (jf_alpha、「こんにちは。今日はいい天気ですね。」) は WAV (24 kHz・mono・2.95 秒)。最初の 1 回は **12.2 秒** (モデルの読み込み)、2 回目は **1.75 秒**。
- 分離: 6 秒の WAV (330 Hz の音 + 読み上げ) を `POST /api/fs/jobs` (`kind: separation`、flac) に流すと、`mix (ボーカル).flac` (245 KB) と `mix (伴奏).flac` (200 KB) の 2 つが元と同じフォルダにできた。GPU (RTX 系、VRAM 12 GB)、数秒で完了。確かめたあと、テスト用の 3 ファイルは消した。
- **G0 の測り直し (Kokoro と LLM が同じグループ `gpu1`):**
  - gemma4:e4b を載せた状態 (VRAM 5.8 GB) で読み上げを 1 回頼むと **7.4 秒** (Kokoro の読み込みを含む)。
  - 読み上げのあと、Ollama の LLM は**下ろされていた** (`ollama ps` が空、VRAM 2.0 GB)。次の LLM の呼び出しは載せ直しで **5.8 秒** (載っているときの 1 回目は 7.5 秒)。
  - 読み上げを含む 1 往復は、LLM の載せ直しで 6〜7 秒伸びる。音声会話を同じグループで続ける場合の待ちはこれが下限。同居させるには、Kokoro を別のグループに置くか、VRAM に余裕のある機械で LLM と Kokoro を別のグループにする。
- 残り (HTTPS・スマホ・GPU の長い曲・取り消しで VRAM が戻ること・設定画面の実表示) は、下の各項のまま。

### 設定と安定 (W・X・T・A・B・C)

- [ ] **AI バックエンドの設定画面と割り当て (W、2026-10-23〜24)** ([ai-backends-table-2026-10-23.md](../../prs/ai-backends-table-2026-10-23.md)・[ai-backends-settings-2026-10-24.md](../../prs/ai-backends-settings-2026-10-24.md))。
  - 設定画面の「チャット既定」「RAG index に使う」などが今の割り当てを出し、保存で `ai_assignments` に入ること。行の状態 (つながる・測った・測らない) と「env が上書きしている」の表示。
  - セットアップを流し直した dev で、backend.env に `AI_INSTALLED_SERVICES` と `OLLAMA_HOST` が出て、`AI_ENDPOINTS` を書いていない環境の既定の表が今と同じ行になること。
  - 保存済みの DB の `caption`・`chat_default` は読むときに捨てる。割り当ては空から始まるので、キャプションが前と同じ行に付くこと。
- [ ] **ベンチマークの行ごとの切り替え (X、2026-10-24)** ([benchmark-switch-2026-10-24.md](../../prs/benchmark-switch-2026-10-24.md))。Anthropic か OpenAI 互換の行を `benchmark: true` にして保存し、ダッシュボードに速さと「呼ぶたびに課金される」の注意が出ること。読み上げと分離の行は既定で ON、生成の行は OFF。
- [x] **思考の ON/OFF (T5、2026-10-23〜24)** 2026-10-26 にユーザーが問題なしとした。 ([chat-thinking-backend-2026-10-23.md](../../prs/chat-thinking-backend-2026-10-23.md)・[chat-thinking-switch-composer-2026-10-24.md](../../prs/chat-thinking-switch-composer-2026-10-24.md))。
  - dev の gemma4:e4b で入力欄の切り替えを ON/OFF し、思考の表示が出る・出ないこと。思考に対応しない行で切り替えが出ないこと。llama-server の行。
  - 管理者が行の深さを変えて保存すると、送る本体が変わること。
  - 実物は dev に無い: gpt-oss (`always`)、Anthropic (`display: summarized`・署名の往復・`between_tools`)。承認の後の続きのターンは保存した履歴から組むので、ツール呼び出しの前の思考のブロックが無く、Anthropic が断れば、その行の思考がプロセスの間外れる。
- [ ] **長い会話を開く軽さ (A、2026-10-23)** ([chat-history-light-2026-10-23.md](../../prs/chat-history-light-2026-10-23.md)・測定は [chat-history-weight-2026-10-23.md](../../research/done/chat-history-weight-2026-10-23.md))。Android の WebView で、長い会話 (思考と大きなツール結果) を開いても OOM にならないこと、上へスクロールで前の 50 件が読み足されること、展開で全文が出ること。追従が外れる不具合 (台本 `long-opens-and-follows-at-the-bottom` が負荷の下で 3 回に 1 回落ちた) は a0b996d2 で直し、4 回続けて通った。
- [ ] **書いている途中のカード (B、2026-10-24)** ([chat-file-draft-2026-10-24.md](../../prs/chat-file-draft-2026-10-24.md))。OpenAI 互換と Anthropic の実物のサーバーで、`write_file` の引数が流れている間「<path> に書いています… N 行」が出て、`tool_start` で本物のカードに替わること。Ollama の行ではカードは `tool_start` から出る。
- [ ] **`present_files` のサムネイル (C、2026-10-23)** ([present-files-thumbnail-2026-10-23.md](../../prs/present-files-thumbnail-2026-10-23.md))。チャットで画像を `write_file`/`run_code` で作らせ、カードのサムネイルが数秒後に出ること。

### 土台 (S・D・K・L・O)

- [ ] **重い AI サービスの枠 (S、2026-10-23)** ([heavy-ai-service-frame-2026-10-23.md](../../prs/heavy-ai-service-frame-2026-10-23.md))。セットアップを流し直して、`systemctl list-units 'rag-*'` のユニットと AI ゲートウェイの振り分けが前と同じに作られること。ジョブの一覧で複数の出力を全部ダウンロードする動き (分離・生成の実画面)。
- [ ] **利用者ごとの指示 (D、2026-10-23)** ([chat-custom-instructions-2026-10-23.md](../../prs/chat-custom-instructions-2026-10-23.md))。dev で指示を保存し、答えの口調が変わること。
- [ ] **ツールの動的な読み込み (K、2026-10-24)** ([chat-tool-search-2026-10-24.md](../../prs/chat-tool-search-2026-10-24.md))。実物のモデル (gemma4:e4b など) が一覧を見て `tool_search` を呼び、読み込んだツールを使えること (選べないときは中核を広げるか一覧の文を直す)。llama-server の行で、読み込みの後のプロンプトの写しが効くこと (`timings` の `prompt_n`)。
- [ ] **サブエージェントの行ごとの同時数 (L1、2026-10-24)** 試験と設定画面の欄の試験は通った。試験で代えられないので実機で見る。
  - 1 本の llama-server の行 (`max_parallel` = 1) で、`task` を 3 つ出させて、順に 1 本ずつ走り、待たされた要求が時間切れにならないこと。
  - 親と子が同じ行のとき、親の次のステップの待ちが、行を 2 本にした場合と比べてどれだけ延びるか (プロンプトの写しが子の要求で追い出されるため)。前後の時間を測る。
  - 管理者が「同時に送る数」を変えて保存したあと、次の要求から効くこと。
- [ ] **`http_request` (O、2026-10-24)** ([chat-http-request-2026-10-24.md](../../prs/chat-http-request-2026-10-24.md)・[chat-http-request-review-2026-10-24.md](../../prs/chat-http-request-review-2026-10-24.md))。本物のサイト (https) への要求 (CONNECT のトンネル)、承認のカードの見え方 (秘密を伏せた引数)。

### 声と音 (V0・F・G・H・U)

- [ ] **読み上げ Kokoro (2026-10-24)** ai-worker のモード・取得・中継は、模擬のエンジンの試験と、手元の venv での 1 文の合成でだけ確かめた。dev のセットアップを流したあとに、次を見る ([tts-kokoro-2026-10-24.md](../../prs/tts-kokoro-2026-10-24.md))。
  - `systemctl status rag-kokoro`、`/etc/rag-system/ai-worker.env` に `AI_MODEL_DIR`、`$AI_MODEL_DIR` に重み・声・UniDic (約 1.1GB) が揃うこと。`fetch_models.py` をもう一度流して何も取らないこと。
  - GPU のグループで、`POST /api/fs/ai/speech` が同じグループのインデックスを止めて読み、終わると再開すること。CUDA で合成できること (Pascal の cu126 でも)。
  - 日本語の読み (「キョ」など、misaki #106)。
  - 英語の声は出していない (espeakng-loader 0.2.4 の espeak-ng が起動でプロセスごと終わる)。足すときは dev で確かめる。
- [ ] **マイクとカメラ (2026-10-24、V0・G1・H1)** 試験と模擬の画面でだけ確かめた。dev が平文の HTTP で、`getUserMedia` が使えない。HTTPS の前に立つものがある環境と、スマホ (iOS・Android のアプリの WebView も) で、次を見る ([chat-media-input-2026-10-24.md](../../prs/chat-media-input-2026-10-24.md))。
  - Caddy の `Permissions-Policy: camera=(self), microphone=(self)` が届き、ブラウザがマイクとカメラの許可を聞くこと。平文の HTTP ではボタンが無効で、理由が `title` に出ること。
  - 入力欄のマイクを押している間だけ録音の印と秒数が出て、離すと入力欄に文字が入ること (送られないこと)。60 秒で自動で止まること。許可を断ったときの案内。
  - 録音のあとの LLM の答えが遅れないこと (Whisper が載ったまま)。Whisper と LLM が同時に載らない GPU (Pascal の機械など) での振る舞い。
  - カメラのボタンで撮った 1 枚が、長辺 1536 px の JPEG の添付になり、画像を受けないモデルでもキャプションの行を通して答えること。ダイアログを閉じるとカメラの灯りが消えること。
  - 音声会話 (G2、10-24 から通話の画面 [chat-voice-call-2026-10-24.md](../../prs/chat-voice-call-2026-10-24.md)): 空の入力欄の送信ボタンから入り、通話の画面の間、状態の円と文が出続けること。入った直後の 1 往復が思考なしで答えること。話し終えて 1 秒ほどで文字になって送られ、答えが書き終わると読み上げが始まること。読み上げ中に話しかけると読み上げと答えが止まること (スピーカーの音で勝手に始まらないこと。イヤホンと内蔵スピーカーの両方)。騒がしい部屋でも部屋の音を話と間違えないこと。スマホのブラウザでも (画面を閉じたときの挙動も)。
  - 音声会話の「画面を見せる」(H2): 入っている間、プレビューと赤い「カメラの映像を送信中」が出続けること。話しかけた答えがカメラの様子に触れること。「カメラ」を切る・「終了」でカメラの灯りが消えること。画面の共有 (10-24 [chat-voice-call-seamless-2026-10-24.md](../../prs/chat-voice-call-seamless-2026-10-24.md)): タブ・ウィンドウ・画面全体を選べ、ブラウザの「共有を停止」で止まり、答えが画面の内容に触れること。声を変えると次の答えからその声で読むこと。会話の行 (`ai_chat_attachments` の行と `ai-chat-attachments/<セッション>/` のファイル) にフレームが残らず、「カメラの画像 (保存なし)」の印だけがあること。
  - Kokoro と LLM と Whisper が同じグループに載ったときの音声入力・音声会話の待ち (G0 の測り直し。F1 が dev に入ってから)。
  - モバイルのアプリ: iOS のマイクの許可の文言、Android の実行時の許可、サーバー以外のオリジンの要求が断られること、カメラの映像がページの中に出ること。
- [ ] **音源の分離 separator (2026-10-24)** サービス・取得・依存は、模擬の子の試験と、手元の venv の CPU での 30 秒の分離でだけ確かめた ([separation-separator-2026-10-24.md](../../prs/separation-separator-2026-10-24.md)・[separation-cpu-measure-2026-10-24.md](../../research/done/separation-cpu-measure-2026-10-24.md))。dev にインストールしたあとに見る。
  - `systemctl status rag-separator`、`$AI_MODEL_DIR/separator/` に onnx と表 3 つ (約 70MB)。
  - GPU で分離できること (onnxruntime-gpu の `CUDAExecutionProvider`、Pascal の cu126)、3 分の曲の時間と VRAM。htdemucs などを許したときの時間。
  - 取り消し (ジョブの `DELETE`) で子が死に、VRAM が戻ること。同じグループのインデックスが、分離のジョブで止まって、終わると再開すること。
  - ベンチマーク (読み上げと分離は既定で ON): ダッシュボードに 2 行出て、実時間の倍率が出ること。
- [ ] **音源の分離のジョブと画面 (U2、2026-10-24)** ([separation-job-2026-10-24.md](../../prs/separation-job-2026-10-24.md))。模擬のエンジンと本物の ffmpeg でだけ確かめた。dev に分離のサービスを入れたあとに、ファイルの詳細パネルの「音を分ける」から 1 曲 (と動画 1 本) を分け、stem が元のフォルダに `<元の名> (ボーカル).flac` などで入ること、同じ名前があれば `_1` が付くこと、長さの上限 (`SEPARATION_MAX_MINUTES`) を超えると断られること、チャットの `separate_audio` のカードを見る。
- [ ] **音声プロジェクトのプレビュー (F3・F4、2026-10-24)** ([voice-project-preview-2026-10-24.md](../../prs/voice-project-preview-2026-10-24.md)・[cevio-talk-preview-2026-10-24.md](../../prs/cevio-talk-preview-2026-10-24.md))。CeVIO の実物の `.ccs` で、トークとソングの見分けの印が合うこと、`CastId` が人の読める名前か。A.I.VOICE・VOICEVOX・AivisSpeech の実物のプロジェクトで文が出ること。
- [ ] **読み上げの画面 (F2、2026-10-24)** ([speech-frontend-2026-10-24.md](../../prs/speech-frontend-2026-10-24.md))。Kokoro が動く dev で、プレビューの読み上げ (チャットの答えのボタン・自動で読む・声の選択は 10-24 に消した。[chat-voice-call-2026-10-24.md](../../prs/chat-voice-call-2026-10-24.md))。

### 翻訳と生成 (I・M・N・R)

- [ ] **動画の字幕の翻訳 (I、2026-10-24)** ([subtitle-translation-2026-10-24.md](../../prs/subtitle-translation-2026-10-24.md))。実物のモデルで、訳の質・数の合う割合 (合わなければ原文の `fallback`)・遅さ。再生位置の先読みとシーク、チャットのターンと同じ行のときの待ち。共有リンクでは言語の選択が出ないこと。
- [ ] **吹き替えの試作 (2026-10-24)** CPU の手元での測定だけ ([dubbing-prototype-2026-10-24.md](../done/dubbing-prototype-2026-10-24.md))。dev にインストールしたあとに、`apps/ai-worker/prototypes/dub_prototype.py` を GPU で流し、分離と合成の時間を測る。出力の `dub.wav` を人が聞いて、速さ (1.3 倍)・声の間・伴奏の下げ方を決める。
- [ ] **シミュレーション (M、2026-10-24)** ([chat-simulation-2026-10-24.md](../../prs/chat-simulation-2026-10-24.md))。Caddy を通した本物のヘッダー (CSP・`X-DNS-Prefetch-Control`・`Referrer-Policy`) での動き。Firefox・Safari。モデルが実際に書いたシミュレーションが、この枠で動くこと (CDN に頼る書き方は動かない)。
- [ ] **画像生成・音楽生成のツール (2026-10-23)** 約束で話す模擬のエンジンでだけ確かめた (エンジンの側はこのリポジトリに無い)。約束で話す層に FLUX.2・YuE2 などを載せたあと、行の URL に入れて、チャットで 1 枚・1 曲を作る。確かめること: 承認のあと保存先に PNG・音声ができる、同じ GPU のグループのインデックスが止まり終わると再開する、取り消しでエンジンの仕事が止まる、行の上限より大きい画像・長い曲を返すエンジンのときジョブが失敗する ([chat-generate-image-music-2026-10-23.md](../../prs/chat-generate-image-music-2026-10-23.md))。

### 独立 (P・Q・Y)

- [ ] **シークバーのストーリーボード (2026-10-23)** ワーカーとストーリーボードの作り方は試験 (本物の ffmpeg を含む) と dev の ffmpeg での手の実行でだけ確かめた。次のデプロイのあとに、起動時の木の走査で前からある動画にストーリーボードができること (`video-storyboards/` に `.jpg` と `.json`)、新しく上げた動画で数秒のうちにできること、シークバーのホバーで場面が出ること (スマホは押して動かす間) を見る ([video-seek-storyboard-2026-10-23.md](../../prs/video-seek-storyboard-2026-10-23.md))。
- [ ] **変換の詳細モード (Q、2026-10-23)** ([ffmpeg-advanced-conversion-mode-2026-10-23.md](../../prs/ffmpeg-advanced-conversion-mode-2026-10-23.md))。dev のバックエンドに入れて、実物のファイルで詳細の変換を流すこと。NVENC・VAAPI を名指ししたときのジョブ (GPU の持ち分を数えること)。スマホの幅 (768px で 1 列) での欄。
- [ ] **アニメーションカーソル `.ani` (2026-10-23)** プレビューは模擬の API の画面 (`vwa-ani`) で、サムネイルは試験でだけ確かめた。共有 dev のバックエンドを差し替えていない。次のデプロイのあとに、実物の `.ani` を置いて、一覧のサムネイル (最初に見せるフレーム) とプレビューの再生を見る ([ani-cursor-preview-2026-10-23.md](../../prs/ani-cursor-preview-2026-10-23.md))。
- [ ] **吹き替え (I4、2026-10-24)** ([dubbing-2026-10-24.md](../../prs/dubbing-2026-10-24.md))。試験は約束で話す模擬のエンジンと偽の `AudioContext` でだけ通した。次のデプロイのあとに、本物の動画で吹き替えを流して耳で確かめること: 読む速さ (頼む上限 1.3 倍)・cue の間 0.15 秒・伴奏の音量 0.75 (ducking は無い)・60 秒ごとの伴奏の継ぎ目・シークと一時停止での追従・訳が長いときの遅れ。`rag-separator` と `rag-kokoro` を GPU で動かしたときの分離の速さ (CPU の試作では 33 秒の音に 32.5 秒)・再生が分離の全部を待たないこと・共有リンクの訪問者にボタンが出ないこと・画面 (メニューの幅・スマホ) の目視。
