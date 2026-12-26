# ai-chat を戻す 段 C11: `ai-chat-base` と rag-core の重複を寄せる (2026-11-20)

方針: [ai-chat-move-back-2026-11-20.md](../plan/done/ai-chat-move-back-2026-11-20.md) の段 C11 と判断 J3。
この文書は C11 のほか、同じ依頼で行った周りの作業 (仲立ちの名前・ユニットの硬さ・apply-config・番人・MCP の失敗の分類・文書) も節を分けて記す。

## 1. 重複を寄せた (J3)

`ai-chat-base` は ai-chat が AI-Router の `ai-router-core` から写した基盤で、いま rag-core にも同じ働きのファイルがある。
1 ファイルずつ比べ、rag-core 側を残して使い手を替えた。

| ai-chat-base のファイル | 行き先 | 備考 |
| --- | --- | --- |
| `env` | `rag_core::env` | rag-core の方が上位 (読みの共通化・キャッシュ・`set_for_test` はキャッシュも捨てる)。`proxy_variable` だけは MCP の確認専用なので `ai-chat-base` に残した (`env.rs` 1 関数) |
| `language` | `rag_core::language` | rag-core は `Accept-Language` の読みと `ts-rs` を足しただけ。base の「配線は主サブタグ」試験を rag-core へ移した |
| `scratch` | `rag_core::scratch` | 本体は同じ。rag-core は作業置き場の関数が多い。base の「リンクは先を消さない」試験を移した |
| `util` | `rag_core::util` | `read_capped_path` は本体が同じ |
| `logging` | 消した | 使い手がなかった (ai-chat のバイナリ用で、いまはサーバーが 1 つ) |
| `http` | `rag_core::http` | 読みの上限の関数は同じ。base の `Clients` (ai・support・external) は rag-core の `Clients` が持つ `backend` (内部トークン入り)・`office`・`identity` を持たないので、**同じ型を渡さず** `rag_core::http::ChatClients` (3 つだけ) を足した。`egress()` は `ai_chat_base::egress_proxy::EgressClient::public_web()` に移した (出口の代理が base にあるため) |
| `ffmpeg` | `rag_core::ffmpeg` | base だけが持っていた `Made`・`Conversion`・`CONVERSIONS`・`conversion()` を rag-core へ。**`output_format_args` はこの表から引く 1 つの表にした** (以前は 2 つの写し)。`jpeg` は `jpg` の別名 |
| `source_scan` | そのまま (base の試験用) | rag-core のものと中身が違う (向こうは木全体を読む) |
| `egress_proxy`・`mcp_confine`・`source_tokens` | `ai-chat-base` に残す | rag-core に相当するものが無い (J3 の「空になれば消す」は、この 3 つがあるので消さない) |
| `converter`・`converter_sandbox`・`process` (+ `env`・`scratch` の base 内の使い手) | **次の節 (別コミット)** | 子の封じ込め |

`ai-chat-base` は `rag-core` に依存するようになった (向きは base → rag-core。rag-core は chat/ のクレートを知らない)。
`ai-harness` も `rag-core` に依存する。「ハーネスは `fs` に依存しない」の番人はそのまま通る (rag-core は `fs` ではない)。

## 2. 子の封じ込めの差 (converter・converter_sandbox・process)

比べたのは ai-chat-base の 3 ファイルと rag-core の同名の 3 ファイル。**別コミット**にした。

先に分かったこと: ai-chat-base の `converter` は、RAG-System に戻ったあとも**どこからも走っていない**。
`fs` の起動は rag-core の `prepare_cgroup` を呼び (`app/startup.rs`)、base の `hide_data_dir_from_converters`・`prepare_cgroup` を呼ぶ所は無く、setup は `ai-chat-convert` 利用者も `/var/lib/ai-chat-convert` も作らない (base の `converter` は「利用者が無い」で止まる)。
使われていたのは `create_output` と、`mcp_confine` が引く 3 つ (`kill_everything_of_ids`・`mcp_cgroup`・uid の束) だけ。
つまり「いまの封じ込め」はもともと rag-core のもの。比べるのは「ai-chat の設計」に対して rag-core が弱くならないか。

### 差の表

| 項目 | ai-chat-base (ai-chat の設計) | rag-core (戻す前) | 戻したあとの rag-core |
| --- | --- | --- | --- |
| 変換用の利用者 | `ai-chat-convert` | `rag-convert` (setup が作る) | `rag-convert` |
| 作業場所 | `/var/lib/ai-chat-convert` | `/var/lib/rag-convert` (`setup/constants.json`) | 同じ |
| uid の束 | 3,100,000 から 4096 | 3,000,000 から 4096 | 3,000,000。MCP の束は 3,110,000 から 1024 のままで、重ならない (試験は番人のまま) |
| uid の取り合い (claims) | `/run/ai-chat/converter-uids` | `/run/rag-system/converter-uids` | 同じ |
| 補助グループ | `setgroups([gid])` (自分のグループだけ) | GPU を使う変換器だけ利用者のグループを残す。ほかは `[gid]` | 同じ。**チャットの経路に `with_gpu` は無い** (ffmpeg・yt-dlp・TTS の出力ファイル) ので同じ動き |
| 網 | 空の網の名前空間。yt-dlp だけ `with_network` | 同じ。仲立ち経由 (非 root) は `with_network` を断る | 同じ |
| マウント・IPC の名前空間 | あり | あり | あり |
| 私有の `/dev` | あり (GPU の変換器は無い) | あり。`with_gpu` のときだけ外す | 同じ |
| 隠すもの | データのフォルダと `hide_paths` (**RAG-System では呼ぶ所が無かった**) | データのフォルダ・FUSE の親・プール・DB のファイル (`/dev/null` で覆う)・動かすプログラムの置き場は残す | 同じ |
| `/run` | **空の tmpfs で覆い、読み取り専用にする** (名前解決・D-Bus・journal の 0666 の社に触れさせない) | 覆わない | **移した**: GPU を使う変換器と網のある変換器を除いて覆う。下の注意 |
| seccomp の禁止 | 同じ | 同じ | 同じ (関数の本体の差は 0) |
| rlimit (NPROC・FSIZE・CORE) | 同じ | 同じ | 同じ |
| 環境 | `converter_keeps_variable`・`child_keeps_variable` | 同じ (本体の差は 0) | 同じ |
| cgroup | `converters` に 2048 タスク・8G。`mcp` を並べて作り MCP の上限も | 環境変数で上限を変えられる。`mcp` は無い | `mcp` を足した (2048 タスク・3G・CPU 2 コア分)。作れなくても `converters` の方は影響されない (best-effort) |
| 仲立ち (broker) | 無い | あり (非 root のとき) | あり |
| `process` の `run_capped` ほか | 基本の実行・まとめて殺す・pipe の読み | 同じ本体 + `GroupedChild`・行読み・メディアの順番待ちつきの実行・`clear_environment`・`stop_requested` | 同じ。base の側にしか無いものは無い (本体の差は 0) |

### 注意 (親が見直すところ)

- **`/run` の覆いを rag-core の変換器すべて (GPU・網のあるものを除く) に足した。** rag-core の変換器 (サムネイル・ImageMagick・exiftool・ffprobe など) の動きが変わる。
  - 網のある変換器 (yt-dlp) は覆わない: このコンテナの `/etc/resolv.conf` は `../run/systemd/resolve/stub-resolv.conf` への symlink で、覆うと名前が引けなくなる。ai-chat の設計は網のある変換器も覆っていた。**ここはチャットの側から見れば弱くなった点** (網のある変換器の `/run` の 0666 のソケットが見える)。名前解決の置き場所を `/run` の外にしてよいなら覆える。
  - GPU の変換器は覆わない: 実行時のロックやソケットを `/run` に置くものがあるかもしれない。確かめていない。
  - この覆いの試験 (`a_converter_does_not_see_run`) と、マウント・`/dev`・環境の root 試験は **root でしか走らず、この作業の環境 (一般利用者) では skipped**。dev コンテナで root の `cargo test -p rag-core --lib converter` を流して確かめる必要がある。
- `kill_everything_of_ids` (MCP の利用者の後始末) は rag-core の `converter` に移した。`setpriv` ではなく `kill -9 -1` を、その uid の変換器として走らせる点は同じ。
- `mcp_confine` は `rag_core::converter` (cgroup・seccomp の表) を引く。`rag_core::converter_sandbox::seccomp` は `pub` にした。
- `ai-chat-base` の `setup_constants` は MCP の置き場 (`/var/lib/ai-chat-mcp`・`/run/ai-chat/mcp-uids`) と出口の代理のポートだけにした。MCP の置き場の名前を `rag-*` に替えるかは決めていない (setup はこれらを作っていない)。

## 3. `ai-chat-base` の番人の行き先

| 旧 `guards.rs` の試験 | 行き先 |
| --- | --- |
| `the_base_reads_the_environment_only_in_env_and_the_log` | 残した (`env.rs` 以外は `std::env` に触れない。log の分は消えた)。rag-core 側にも `no_module_renames_an_env_helper` ほか |
| `the_base_builds_on_no_crate_of_ai_routers_or_the_chats` | 残した (依存は `rag-core` だけ) |
| `the_base_names_no_user_or_place_but_the_chats` | 消した (製品が 1 つになった。名前は rag のもの) |
| `a_program_is_started_by_the_converter_alone` | 残した (本番のコードは何も起こさない。`rag-core` の `every_program_the_crate_starts_is_accounted_for` も見る) |
| `no_media_command_bypasses_the_input_guard` | rag-core の同名の試験 (ffmpeg.rs) |
| `clients_are_made_and_replies_read_in_http_alone` | rag-core の `clients_are_made_here_and_the_token_header_is_named_here`・`no_reply_is_read_without_a_limit_anywhere`。ハーネス側にも読みの上限の番人がある |
| `the_base_prints_nothing` | 残した |
| `the_guards_find_what_they_look_for` | 残した (使う規則だけ) |
| `the_tests_shared_with_ai_routers_copies_keep_their_bodies` | 消した (写しが同じ木の中に 1 つになった) |

ハーネスの番人 (環境・待ちの順番) は名前を `ai_chat_base` から `ai_chat_base` と `rag_core` の両方に広げた。`rag_core::arbiter`・`rag_core::config` はハーネスが名指しできない (待ちと行の表は AI-Router のもの)。

## 4. run_code の仲立ちの名前を `ai-chat-*` から `rag-*` に

互換のコードは書いていない (旧名の受け口も、旧名の撤去もしない。まだ誰にも入れていない)。

| 前 | 後 |
| --- | --- |
| クレート `ai-chat-sandbox-broker` (`ai_chat_sandbox_broker`)・バイナリ `ai_chat_sandbox_broker` | `rag-sandbox-broker` (`rag_sandbox_broker`)。置き場 `apps/backend-rs/chat/sandbox-broker` はそのまま |
| ユニット `ai-chat-sandbox-broker.{service,socket}` | `rag-sandbox-broker.{service,socket}` (`deploy/sandbox-broker/`。旧ファイルは `git rm`) |
| ソケット `/run/ai-chat-sandbox-broker.sock`・グループ `ai-chat-sandbox-clients`・`RuntimeDirectory=ai-chat-sandbox` (`/run/ai-chat-sandbox`) | `/run/rag-sandbox-broker.sock`・`rag-sandbox-clients`・`rag-sandbox` |
| 設定 `/etc/ai-chat/sandbox-broker.toml` | `/etc/rag-system/sandbox-broker.toml` (`/etc/rag-system` は元からある。`config_checksums` の `/etc/ai-chat` の項を消した) |
| 像 `ai-chat-code-sandbox:1`・ラベル `ai-chat.code-sandbox.source`・Python のプロジェクト名 | `rag-sandbox-code:1`・`rag.code-sandbox.source`・`rag-sandbox-code` (`deploy/code-sandbox` の pyproject・uv.lock・requirements の「via」) |
| 実行の印 (コンテナのラベル `ai-chat.run-code=1`・名前の頭 `ai-chat-code-`) | `rag.run-code=1`・`rag-run-` (最終形。検証の節) |

設定名 `AI_CHAT_SANDBOX_*`・`AI_CHAT_CODE_SANDBOX` と設定の鍵 `ai_chat_sandbox_*` は替えていない (依頼の外。画面と文書の語を揃えるときに決める)。
`deploy/yt-dlp` の Python のプロジェクト名 `ai-chat-yt-dlp` も依頼の外なので残した。

## 5. 仲立ちのユニットの硬さ

比べたのは ai-chat の `deploy/sandbox-broker/ai-chat-sandbox-broker.service` (このリポジトリの写しと全く同じだった)。
root のユニットで、PID の隔離 (`PrivatePIDs=yes`) を足せるかを見た。**足さなかった**。

- `PrivatePIDs=yes` は `/proc` を新しく積むので、ユニットは**マウントの名前空間**を持つことになる。仲立ちは作業場所 (サイズつきの tmpfs) を自分でマウントし、Docker の daemon がそれを bind する。ユニットの冒頭の注に、マウントの名前空間を持つと daemon から見えない (空のフォルダに見える) ことがあり、`PrivateTmp`・`ProtectSystem` などを付けない理由として書いてある (example-ai-router の実機の結果)。`PrivatePIDs` も同じ名前空間を作る。
- 作業場所のマウントが daemon に伝わる設定 (`MountFlags=shared`) で足りるかは、実機のユニット (systemd 257・root・Docker・gVisor) でないと確かめられない。この作業の環境は一般利用者で、ユニットを起動できない。確かめないまま足すと、`run_code` が「空のフォルダ」で動くか、すべて失敗する。
- 足せる設定はすでに入っている (`NoNewPrivileges`・`CapabilityBoundingSet` の 3 つ・`RestrictAddressFamilies=AF_UNIX`・`IPAddressDeny=any`・`RestrictNamespaces`・`LockPersonality`・`MemoryDenyWriteExecute`・`RestrictRealtime`・`RestrictSUIDSGID`・`SystemCallArchitectures`・`LimitCORE=0`)。`ProtectKernelModules`・`ProtectKernelLogs`・`ProtectClock` は capability の束がもう `CAP_SYS_MODULE`・`CAP_SYSLOG`・`CAP_SYS_TIME` を持たないので、足しても守りは増えない。`SystemCallFilter` は同じユニットで docker の client が走るので付けられない (注に書いてある)。
- 仲立ちは SIGTERM を受けて走っている run を止めてから終わる (ユニットの注)。`PrivatePIDs` を付ける場合に要る「ハンドラの無い SIGTERM を捨てる」対策は、すでに要らない形。

番人 `units_that_share_a_user_do_not_see_each_other_in_proc` の root の許可の名簿は、ユニットが 3 つ (バックエンド・loopback-guard・仲立ち) のまま。名前が変わったので並びだけ直した。外すには実機で `PrivatePIDs=yes` + `MountFlags=shared` で `run_code` が通ることを見る必要がある。

## 6. apply-config で `AI_CHAT_CODE_SANDBOX` を true から false にしたとき

前: `render_config` が仲立ちの設定とユニットのファイルを消すだけで、動いている仲立ちは止まらず、ユニットの名で `systemctl restart` に回って失敗した (ファイルが無い)。
後: `apply_config` が、書き直す前 (ユニットのファイルがまだあるうち) に `stop_sandbox_broker` を呼ぶ。ソケットを先に `disable --now` し、次にサービス (ソケットが残ると呼ばれるたびに起こされる)。`start_sandbox_broker` の「入れない」側も同じ関数を使う。
試験: `apply_config_stops_the_sandbox_broker_before_its_units_go` (関数の本文と順序)・`apply_config_restarts_what_reads_a_changed_file_...` に「false のとき `render_config` の前に止める・true のとき止めない」を足した。実機の `systemctl` は走らせていない。

## 7. 落ちていた番人 2 つ (番人は緩めていない)

- `chat_files_of_the_server::every_file_of_the_chat_has_a_place` (`src/lib.rs`): `src/ai_chat/` の 2 つの置き場 (`engine_status.rs`・`turns/`) が `FILES` の名簿に無かった。名簿に 2 行足した (この番人は「置き場は 1 つずつ理由をつけて名簿に入れる」設計で、例外の欄を足したのではない。テスト専用の `scripted_line`・`chat_turn_tests` は元から名簿の外)。
- `duplicate_functions::no_function_body_is_written_twice`: `turns/own.rs` の `NoStorage` の `check_save` と `save` が同じ本文だった。`save` を「`check_save` と同じ理由で断る」(`self.check_save(..).await.map(|()| Vec::new())`) に直した。断る文は 1 か所。

## 8. MCP のサーバーの失敗にコードをつけた

`engine_status` の `error` は、サーバーの失敗の文をそのまま返していた。失敗の種類を型のうちに決め、画面は種類ごとの文で言い、生の文は「詳しく」に置く。

- ハーネス (`chat/harness/src/mcp.rs`): `McpFailureCode` (`invalid`・`blocked`・`not_started`・`unreachable`・`timeout`・`unauthorized`・`protocol`) と `McpFailure { code, message }`。`connect_with`・`pool.acquire`・`with_client`・`discover_server` が `McpFailure` を返す。決める場所は、型が残っているところだけ: 定義が使えない (`invalid`)・出口の代理や proxy 設定 (`blocked`)・`StdioRun::begin`/`create_mcp_client` (`not_started`)・SDK の `McpSdkError`/`TransportError` の型 (`classify_sdk_error`: HTTP 401/403 は `unauthorized`、HTTP の接続の失敗は `unreachable`、`reqwest` の時間切れ・`ShutdownTimeout`・`Cancelled` は `timeout`、stdio の `Io`・`ProcessError` は `not_started`、そのほかは `protocol`)・掃引の時間切れ (`timeout`)。**文から決めていない。**
- `errors` の行に `code` を足した (利用者向けの `status_value` にも。URL を伏せるのは文の方だけ)。
- `fs` (`engine_status.rs`): `McpServerStatus.code: Option<McpFailureCode>` (ts-rs の型は `fs` 側の同名の enum。試験 `the_codes_are_the_harness_codes` が、ハーネスの 7 つが全部読めることを見る)。`api.generated.ts` を `RAG_WRITE_GENERATED=1` で書き直した。
- 画面 (`McpServersPart.tsx`): コードごとの文 (`settings.chat.status.mcp.failure.<code>`、ja・en) と、`<details>` の「詳しく」に生の文。コードが無い失敗は従来の「つながりません」。vitest 3 件 (コードの文・生の文・コードなし・両言語に全コードの文)。

## 9. ai-chat の文書 (LC-10)

ai-chat の `docs/` は 4 つ (`chat-harness.md`・`chat-protocol.md`・`chat-ui-theming.md`・`setup.md`)。

| 文書 | 扱い | 理由 |
| --- | --- | --- |
| `chat-harness.md` | `docs/chat-harness.md` に写して今の形に直した | ハーネス (ループ・MCP・`http_request`・エージェントの道具) の説明で、ここにしか無い。設定名は `ai_chat_*` に、パスは `chat/harness/` に、ブラウザの節は「利用者のタブ」(B1b) に、MCP の閉じ込めの節は「インストーラがまだ作っていない」と書いた。数字は上限・既定を `settings.rs` と `chat/harness/src/` の定数に当てた (確かめたものと確かめていないものは文書の冒頭に書いた)。AI_Chat.md の冒頭からリンクした |
| `chat-protocol.md` (976 行) | 写さない | トークン (`aic_`・`aics_`)・`POST /v1/turns`・`/v1/capabilities`・CORS など、**別のサーバーと呼び手のアプリの間の取り決め**。いまは同じプロセスの中の呼び出し (`ports`・`host_tools`) で、画面が読む出来事の型は `chat/contract/src/wire.rs` と生成された `turn.generated.ts` が正。残る内容 (出来事の流れ・確認のカード) は AI_Chat.md と chat-harness.md が持つ |
| `chat-ui-theming.md` | 写さない | `--chat-*` の色の取り決めは `chat-ui` のパッケージのもの (RAG-System は画面を自分の部品に戻した)。`apps/chat-ui/` は追跡外 (別の作業) なので、その README の側に置くのが正しい |
| `setup.md` | 写さない | ai-chat のインストーラの説明。RAG-System の `docs/setup.md` が持つ。MCP の家・uid の置き場・18411 の nft をインストーラが作っていない点は、LC-11 の観点に書いた |

## 検証

- `cargo test --workspace --lib --locked -j2` (CARGO_INCREMENTAL=0): ai-chat-base 40・ai-harness 263・ai-host-contract 23・fs 1518 (1 ignored)・rag-core 324・rag-sandbox-broker 29 (1 ignored) 全部通った。root でしか走らない試験 (`/run` の覆いほか) は skipped。
- vitest `components/Config/ChatSettings` 12 件・eslint 通った。`scripts/tests/test_assets_dist.py` 17 件通った。`scripts/check-doc-links.py`: 新しい落ちは無い (既存の FM 音源の 4 件のみ)。
- 節 4 の名前の替えのあとで、像の名前を `rag-sandbox-code:1`、実行の名前の頭を `rag-run-` にした: ハーネスの番人 `the_chat_goes_by_names_of_its_own` が、旧 RAG-System の砂場の名前 (`rag-code`・`rag-system.run-code`) を「もう使わない名前」の名簿に持っているため、それとぶつからない名にした (番人は緩めていない。コンテナのラベルは `rag.run-code=1`)。番人の「チャットの名前」の確認は `rag-` に、uv プロジェクトの確認は `rag-sandbox-code` に更新した。
- 実機 (dev) で未確認: root での変換器の試験 (`/run` の覆い)・`rag-sandbox-broker` ユニットの起動・apply-config の true→false。
