# 実機確認が残っている修正

修正は入っているが、動作を実機で見ていないもの。コードの問題ではなく確認作業。

2026-10-13 に、常設の残課題表 remaining.md を廃止してこの文書に移した (本文は移しただけで、書き換えていない)。remaining.md の項目番号は、それまでのコードのコメントと過去の文書が指していた番号で、[docs/AI/README.md](../../README.md) の「remaining.md の廃止」に対応を書いた。

---

09-06 で修正したが動作を実機で見ていないもの。コードの問題ではなく**確認作業**。

- [ ] **5-8** WOPI ハンドラの共有 (`share_`) 経路 — パスワード付き共有を Collabora で開く / 長時間編集の保存
- [x] **8-4** systemd ハードニング — 次回 `async-setup.sh` 実行後にサービス起動を確認。2026-10-19 に dev で `./async-setup.sh --dev` を流し、今のユニット (`ProtectSystem=strict`・`PrivatePIDs=yes` など) でサービスが全部起動した ([architecture-review-setup-verify-2026-10-19.md](../../prs/architecture-review-setup-verify-2026-10-19.md))。止めるときに、インデックスワーカーと whisper が SIGTERM を受けずに 90 秒待つことが分かった ([pid-namespace-sigterm-2026-10-19.md](pid-namespace-sigterm-2026-10-19.md))。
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
- [ ] **アニメーションカーソル `.ani` (2026-10-23)** プレビューは模擬の API の画面 (`vwa-ani`) で、サムネイルは試験でだけ確かめた。共有 dev のバックエンドを差し替えていない。次のデプロイのあとに、実物の `.ani` を置いて、一覧のサムネイル (最初に見せるフレーム) とプレビューの再生を見る ([ani-cursor-preview-2026-10-23.md](../../prs/ani-cursor-preview-2026-10-23.md))。
- [ ] **シークバーのストーリーボード (2026-10-23)** ワーカーとストーリーボードの作り方は試験 (本物の ffmpeg を含む) と dev の ffmpeg での手の実行でだけ確かめた。次のデプロイのあとに、起動時の木の走査で前からある動画にストーリーボードができること (`video-storyboards/` に `.jpg` と `.json`)、新しく上げた動画で数秒のうちにできること、シークバーのホバーで場面が出ること (スマホは押して動かす間) を見る ([video-seek-storyboard-2026-10-23.md](../../prs/video-seek-storyboard-2026-10-23.md))。
- [ ] **読み上げ Kokoro (2026-10-24)** ai-worker のモード・取得・中継は、模擬のエンジンの試験と、手元の venv での 1 文の合成でだけ確かめた。dev のセットアップを流したあとに、次を見る ([tts-kokoro-2026-10-24.md](../../prs/tts-kokoro-2026-10-24.md))。
  - `systemctl status rag-kokoro`、`/etc/rag-system/ai-worker.env` に `AI_MODEL_DIR`、`$AI_MODEL_DIR` に重み・声・UniDic (約 1.1GB) が揃うこと。`fetch_models.py` をもう一度流して何も取らないこと。
  - GPU のグループで、`POST /api/fs/ai/speech` が同じグループのインデックスを止めて読み、終わると再開すること。CUDA で合成できること (Pascal の cu126 でも)。
  - 日本語の読み (「キョ」など、misaki #106)。
  - 英語の声は出していない (espeakng-loader 0.2.4 の espeak-ng が起動でプロセスごと終わる)。足すときは dev で確かめる。
- [ ] **音源の分離 separator (2026-10-24)** サービス・取得・依存は、模擬の子の試験と、手元の venv の CPU での 30 秒の分離でだけ確かめた ([separation-separator-2026-10-24.md](../../prs/separation-separator-2026-10-24.md)・[separation-cpu-measure-2026-10-24.md](../../research/open/separation-cpu-measure-2026-10-24.md))。dev にインストールしたあとに見る。
  - `systemctl status rag-separator`、`$AI_MODEL_DIR/separator/` に onnx と表 3 つ (約 70MB)。
  - GPU で分離できること (onnxruntime-gpu の `CUDAExecutionProvider`、Pascal の cu126)、3 分の曲の時間と VRAM。htdemucs などを許したときの時間。
  - 取り消し (ジョブの `DELETE`) で子が死に、VRAM が戻ること。同じグループのインデックスが、分離のジョブで止まって、終わると再開すること。
  - ベンチマーク (読み上げと分離は既定で ON): ダッシュボードに 2 行出て、実時間の倍率が出ること。
- [ ] **マイクとカメラ (2026-10-24、V0・G1・H1)** 試験と模擬の画面でだけ確かめた。dev が平文の HTTP で、`getUserMedia` が使えない。HTTPS の前に立つものがある環境と、スマホ (iOS・Android のアプリの WebView も) で、次を見る ([chat-media-input-2026-10-24.md](../../prs/chat-media-input-2026-10-24.md))。
  - Caddy の `Permissions-Policy: camera=(self), microphone=(self)` が届き、ブラウザがマイクとカメラの許可を聞くこと。平文の HTTP ではボタンが無効で、理由が `title` に出ること。
  - 入力欄のマイクを押している間だけ録音の印と秒数が出て、離すと入力欄に文字が入ること (送られないこと)。60 秒で自動で止まること。許可を断ったときの案内。
  - 録音のあとの LLM の答えが遅れないこと (Whisper が載ったまま)。Whisper と LLM が同時に載らない GPU (Pascal の機械など) での振る舞い。
  - カメラのボタンで撮った 1 枚が、長辺 1536 px の JPEG の添付になり、画像を受けないモデルでもキャプションの行を通して答えること。ダイアログを閉じるとカメラの灯りが消えること。
  - 音声会話 (G2): スイッチを入れている間、危険色の印と状態が出続けること。話し終えて 1 秒ほどで文字になって送られ、答えが書き終わると読み上げが始まること。読み上げ中に話しかけると読み上げと答えが止まること (スピーカーの音で勝手に始まらないこと。イヤホンと内蔵スピーカーの両方)。騒がしい部屋でも部屋の音を話と間違えないこと。スマホのブラウザでも (画面を閉じたときの挙動も)。
  - 音声会話の「画面を見せる」(H2): 入っている間、プレビューと赤い「カメラの映像を送信中」が出続けること。話しかけた答えがカメラの様子に触れること。スイッチを切る・音声会話を閉じるとカメラの灯りが消えること。会話の行 (`ai_chat_attachments` の行と `ai-chat-attachments/<セッション>/` のファイル) にフレームが残らず、「カメラの画像 (保存なし)」の印だけがあること。
  - Kokoro と LLM と Whisper が同じグループに載ったときの音声入力・音声会話の待ち (G0 の測り直し。F1 が dev に入ってから)。
  - モバイルのアプリ: iOS のマイクの許可の文言、Android の実行時の許可、サーバー以外のオリジンの要求が断られること、カメラの映像がページの中に出ること。
- [ ] **画像生成・音楽生成のツール (2026-10-23)** 約束で話す模擬のエンジンでだけ確かめた (エンジンの側はこのリポジトリに無い)。約束で話す層に FLUX.2・YuE2 などを載せたあと、行の URL に入れて、チャットで 1 枚・1 曲を作る。確かめること: 承認のあと保存先に PNG・音声ができる、同じ GPU のグループのインデックスが止まり終わると再開する、取り消しでエンジンの仕事が止まる、行の上限より大きい画像・長い曲を返すエンジンのときジョブが失敗する ([chat-generate-image-music-2026-10-23.md](../../prs/chat-generate-image-music-2026-10-23.md))。
- [ ] **吹き替えの試作 (2026-10-24)** CPU の手元での測定だけ ([dubbing-prototype-2026-10-24.md](dubbing-prototype-2026-10-24.md))。dev にインストールしたあとに、`apps/ai-worker/prototypes/dub_prototype.py` を GPU で流し、分離と合成の時間を測る。出力の `dub.wav` を人が聞いて、速さ (1.3 倍)・声の間・伴奏の下げ方を決める。
- 運用メモ (2026-10-19): dev は 127.0.0.1 で待ち受けている。確認のセットアップを、待ち受けだけをループバックにした写し (`rag-dev-verify.toml`) で流したためである。
  - 手元の `rag-dev.toml` は、認証なしのまま Tailscale のアドレスに出す設定で、セットアップの検査 (`ALLOW_NO_AUTH_REMOTE`) が止める。
  - Tailscale から使うには、認証を有効にするか、`ALLOW_NO_AUTH_REMOTE = true` を書く。どちらにするかは運用者が決める。
- [x] **死活の裏の巡回 (2026-10-18)** バックエンドの再起動を伴うので、ここに書く約束だった ([ai-liveness-polling-2026-10-16.md](../../plan/done/ai-liveness-polling-2026-10-16.md))。dev に入れて確かめた: 再起動の直後は全部「確認中」で、2 秒ほどで別ノードの 3 つ (落ちている機械) だけが停止になる。`/system/services` と `/ai/status` は落ちている行があっても 1 ms ほどで返る。チャットのメニューは応答しない 4 行に「応答なし」を付け、選べる。ダッシュボードの顔の行が顔のサービスの状態を出す。記録は [ai-liveness-polling-2026-10-18.md](../../prs/ai-liveness-polling-2026-10-18.md)。
- [x] **インラインスタイルの CSS Modules 化 (2026-10-14)** 2026-10-14 に dev (Vite の開発サーバーがリポジトリをそのまま配っているので、push した版がそのまま出ている) を実データのまま headless Chrome で開き、2 テーマで確かめた。エクスプローラ・写真の 6 つのタブと地図の範囲選択・写真を開いた画面と情報の面と顔のメニュー・チャット・ダッシュボード・操作ログ・設定・プレビュー 30 種 (動画と音声の文字起こしの面を含む)・スマホ幅の 6 画面で、`undefined` のクラス・横のはみ出し・移行に関わる console のエラーは 0 件、見た目の崩れも無かった。地図の外皮 (タイルのフィルター・54px のマーカー)、FontFace で読み込んだ書体、V86 の焦点の規則が自分の iframe だけに効くこと (全体の `iframe:focus` が無い) も計算済みスタイルで確かめた。見られなかったもの: V86 の仮想マシンの画面 (dev にある VHD は可変長で v86 が起動しない)、draw.io (外部の `embed.diagrams.net` が 403)、NES (dev にエミュレータの資材が無い)。手順と結果は [inline-style-to-css-modules-2026-10-14.md](../../prs/inline-style-to-css-modules-2026-10-14.md) の「dev での確認」。

- [ ] **サブエージェントの行ごとの同時数 (L1、2026-10-24)** バックエンド (`services/llm_slots.rs`・`ai_chat/subagent.rs`) の試験と、設定画面の「同時に送る数」の欄の試験は通った。試験で代えられないので実機で見る。
  - 1 本の llama-server の行 (`max_parallel` = 1) で、`task` を 3 つ出させて、順に 1 本ずつ走り、待たされた要求が時間切れにならないこと。
  - 親と子が同じ行のとき、親の次のステップの待ちが、行を 2 本にした場合と比べてどれだけ延びるか (プロンプトの写しが子の要求で追い出されるため)。前後の時間を測る。
  - 管理者が設定画面で「同時に送る数」を変えて保存したあと、次の要求から効くこと。
