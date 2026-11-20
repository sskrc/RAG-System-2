# C7: インストーラが run_code の仲立ち・gVisor・像を入れる

方針: [ai-chat-move-back-2026-11-20.md](../plan/open/ai-chat-move-back-2026-11-20.md) の C7 (判断 J9)。
ai-chat のインストーラ (`60-sandbox.sh`・`10-packages.sh`) のやり方を、RAG-System の `setup/` の形に写した。

## 入れるもの (`AI_CHAT_CODE_SANDBOX = true` のときだけ)

| 何を | どこで |
| --- | --- |
| gVisor (`runsc`) の apt リポジトリと鍵 (指紋を固定) | `setup/container/10-packages.sh` の `install_gvisor`。bootstrap の `install_docker` の次の段 |
| Docker の確認・`runsc install -- --oci-seccomp`・`systemctl reload docker` | `setup/container/65-code-sandbox.sh` (新規) の `configure_gvisor` |
| 像 `ai-chat-code-sandbox:1` (`deploy/code-sandbox` の中身のハッシュがラベル) | 同 `build_code_sandbox_image`。並列の段の仕事 `code-sandbox` (`70-phases.sh`) |
| 仲立ちの設定 `/etc/ai-chat/sandbox-broker.toml` と 2 つのユニット (`deploy/sandbox-broker/` のまま) | 同 `write_sandbox_broker_config`・`write_sandbox_broker_units`。`write_app_units` から呼ぶので `render`・`apply-config` も同じものを書く |
| 仲立ちのバイナリ | `build_backend` (workspace の全 bin) が作る `ai_chat_sandbox_broker` を、root 所有で `/usr/local/bin` へ写す (dev のビルドはビルド用の利用者の持ち物なので、root は写しを走らせる)。`start_app_units` が写して起動し、`status` の `ready` を待つ。答えなければ止まる |

Docker 自体は、サポートサービス (compose) のために元から入っている (`install_docker`)。入れないとき (`false`) は、設定・ユニットを書かず (あれば消す)、ユニットを止める。

## 設定

- `AI_CHAT_SANDBOX_BROKER` ほか fs が仲立ちに話す設定は、C2 で `settings!` に入っていたものを、そのまま使う (ソケットは `/run/ai-chat-sandbox-broker.sock`)。
- ホストの検査 (`setup/host/20-config.sh`): `AI_CHAT_CODE_SANDBOX` は真偽値、`AI_CHAT_SANDBOX_CONCURRENT` は 1〜64、`AI_CHAT_SANDBOX_TIMEOUT_SECONDS` は 600 以下・`AI_CHAT_SANDBOX_MEMORY_MB` は 2048 以下 (仲立ちの `[max]`。越えると 1 回の実行が丸ごと断られる)。
- 既定は **false のまま** (入れる側が選ぶ。gVisor と像のビルドが要るため、ai-chat の既定 true には合わせなかった)。

## 消したもの

- `ai-chat-assets.manifest.json` (git 管理のファイル)。`assets-dist.py` に ai-chat だけの束の処理は無く (manifest の行だった)、文面とテストの 2 つの manifest の表から外した。
- `.github/workflows/ci.yml` の `AI_CHAT_ASSETS_TOKEN` と ai-chat の `ensure`。
- `vendor/ai-chat-crates`・`vendor/ai-chat-packages` は git に載っていない (`.gitignore` の `/vendor/`)。Cargo と pnpm は参照していない (`ai-host-contract` は `chat/contract` の path) ので、消してよいが、ここでは触っていない。
- `setup/` に ai-chat の URL・トークンの設定は C2 で既に無かった。残っていた注釈 (`10-settings.sh`・`lib/assets.sh`・`build-info.sh`) を直した。

## 試験

- `sandbox-broker` の `the_file_the_installer_renders_is_one_the_broker_takes` の `#[ignore]` を外し、`async-setup.sh render` の出力 (設定・ユニット 2 つが雛形のまま・ソケット・像・グループの定数) を見る。docker は要らない。
- rag-core の `the_setup_runs_no_ai`: 禁止語から `code-sandbox` を外した (像の置き場 `deploy/code-sandbox` は AI のモデルではない。残りの語はそのまま)。`AI_CHAT_CODE_SANDBOX` ありの描画で仲立ちの 3 つのファイルが出て、無しでは出ないことを足した。
- `scripts/tests/test_assets_dist.py`・`test_vendor_packages.py` を、manifest が 1 つ・チャットのクレートが `chat/` にある形に直した。

## 検証

`bash -n`・`scripts/tests` の 2 本・`cargo test -p rag-core --lib setup_script` (27 件)・`cargo test -p ai-chat-sandbox-broker` (29 件)。dev での通しは C13。

## dev で確かめること (C13)

- `AI_CHAT_CODE_SANDBOX = true` で入れ直し: `docker info` の Runtimes に `runsc` (`--oci-seccomp`)・`docker image ls` に像・`systemctl status ai-chat-sandbox-broker.socket`・仲立ちの `status` が `ready`。
- チャットの `run_code` が出て、実行できる。
- 並列の段で `runsc install` の `reload docker` が、同じ段のサポートサービス (compose) と競合しないか。
- `./async-setup.sh apply-config` で `AI_CHAT_SANDBOX_CONCURRENT` を変えて、仲立ちだけが再起動される。

## 残り

- バックエンドは root で、ユニットが mount namespace を持たない (FUSE の都合)。ai-chat のサーバーは docker のソケットを `InaccessiblePaths` で隠していたが、ここでは隠せない。仲立ちは「1 回の実行が頼めること」を絞るもので、root が docker に触れることは絞らない。
- `apply-config` で `true` → `false` にしても、動いている仲立ちは止まらない (ファイルは消える)。止めるには全体を流し直す。
- `docs/setup.md`・`docs/ai-features.md`・`CLAUDE.md` の AI_CHAT_URL・トークン・`ai-chat-assets.manifest.json` の記述は C12 の分で、まだ古い。
