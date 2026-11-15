# git に載せない資産の配布 (web-assets)

数百 MB を超えるファイルは git のリポジトリに置けないので、GitHub Releases から配ります。リポジトリにコミットするのは manifest (リリースのタグ・束ごとの sha256) だけです。道具は [scripts/assets-dist.py](../scripts/assets-dist.py) の 1 つで、リポジトリ直下の `*.manifest.json` を同じ形で扱います (`files` の行は、Release の資産 1 つ (`asset`) か URL から取る 1 ファイルです)。セットアップは直下の `*.manifest.json` を全部取ります (`setup/lib/assets.sh` の `asset_manifests`。取るのはホストだけ。コンテナはキャッシュから展開するだけで、トークンも非公開リポジトリへの道も持たない)。フロントエンドが要らない node (`INSTALL_FRONTEND=false`) は web-assets を取りません。

RAG-System は AI を動かしません。AI-Router とチャットを使うための資産 (crate と画面のパッケージの tarball) は、それぞれの製品のリポジトリの Release から取ります。AI-Router は `v0.5.0`、チャット ([sskrc/ai-chat](https://github.com/sskrc/ai-chat)) は `v0.1.0`、画面の共通の部品 ([sskrc/ui-kit](https://github.com/sskrc/ui-kit)) は `v0.2.0` です。どれも非公開です。llama.cpp・whisper.cpp・モデルなどの束 (旧 `native-stack.manifest.json`) は、AI-Router のリポジトリ ([sskrc/ai-router](https://github.com/sskrc/ai-router)) のものです。

| manifest | 中身 | 置き場所 |
| --- | --- | --- |
| [web-assets.manifest.json](../web-assets.manifest.json) | フロントエンドの大きなランタイム (EmulatorJS・Ruffle・Scratch のエディター・WebVensim のエディタ) | `apps/frontend-web/public/` の下 |
| [ai-router-assets.manifest.json](../ai-router-assets.manifest.json) | AI-Router の crate (`ai-contract`・`ai-router-client`・`llm-wire`) の束と、型のパッケージ (`@sskrc/ai-router-types`) の tarball | `vendor/ai-router-crates/`・`vendor/ai-router-packages/` (git 管理外。cargo は path 依存、pnpm は `file:` で読む) |
| [ai-chat-assets.manifest.json](../ai-chat-assets.manifest.json) | チャットの crate (`ai-host-contract`) の束と、画面のパッケージ (`@sskrc/chat-ui`・`@sskrc/chat-types`・`@sskrc/chat-sdk`) の tarball | `vendor/ai-chat-crates/`・`vendor/ai-chat-packages/` (同じ)。crate の束は `vendor/ai-router-crates/` の隣に置く (`ai-host-contract` が、隣の `ai-contract` を相対の path で読む) |
| [ui-kit-assets.manifest.json](../ui-kit-assets.manifest.json) | 画面の共通の部品 (`@sskrc/ui-kit`) の tarball | `vendor/ui-kit/` (同じ) |

FM 音源ビューアの WASM の束 (`fm-audio.tar.gz`) と、それに対応するソースの束 (`fm-audio-sources.tar.gz`) も、この道具と manifest の形で配ります (`apps/fm-audio/fm-audio-assets.manifest.json`。最初の Release を切るまでは直下に置きません)。ビルド・ライセンスの表示・Release の手順は [fm-audio.md](fm-audio.md) に書きました。

ほかの製品の束と tarball は、その行が自分の `repo` と `release_tag` を持ちます。版を上げるときは、行の名前 (`name`・`asset`・`path`) を新しい版に書き替えてから `scripts/assets-dist.py pin <manifest> <資産の名前> --tag <タグ>` で大きさと sha256 を取り直し、`scripts/vendor-packages.py write` で `package.json` の版と `pnpm.overrides` を合わせ、`corepack pnpm install` でロックを追わせます。

## 束

manifest の `bundles` は、ディレクトリ 1 つを固めた束です。束には、選ぶための印 (`--select key=v1,v2` で絞れる任意のキー) を付けられます。`files` は URL から取る 1 ファイルです。今の web-assets の束に印は付いていません (全部取ります)。

## セットアップでの流れ

1. ホスト: `Ensuring web assets` の段が、すべての manifest の束とファイルを `.assets-cache/` (sha256 の名前) に取ります。取ってあれば何もしません。dev では束をホストの木にも展開します (Vite がホストの木を配るため)。
2. ホスト: 送る段の `assets` のジョブが、コンテナの `/var/lib/rag-system/assets-cache/` に無い束だけを送ります。2 回目からは、変わった束だけが動きます。dev では送りません (木はホストのもの)。
3. コンテナ: workers の段の最初 (`unpack_assets`) が、束を木 (`/opt/rag-system`) に展開します。束のディレクトリの `.bundle-sha256` が同じなら、展開し直しません。展開したファイルの時刻は、アーカイブの時刻ではなく展開した時刻です。同じバイト列で作るリリースは時刻を 0 にそろえるので、そのままでは大きさの同じ新しいファイルを、Caddy や Vite が「変わっていない」と答えてしまいます。

木 (ソース) は、git が追跡するファイルだけを送ります (`build_and_push_payload_archive`)。web-assets は束で別に送るので、木には入りません。

## 手で取る

```bash
scripts/assets-dist.py ensure web-assets.manifest.json
# 手元を manifest と照らす
scripts/assets-dist.py verify web-assets.manifest.json
```

private のリポジトリなので、Releases から取るには認証が要ります。`gh auth login` してあればそのまま動きます。gh が無ければ `GITHUB_TOKEN` (Fine-grained PAT / Contents: read-only) を設定すると、curl と API で取ります。トークンは、取る manifest のリポジトリを全部読めるものにします。Fine-grained PAT なら、このリポジトリ (web-assets の Release)・`sskrc/WebVensim` と、`sskrc/ai-router`・`sskrc/ai-chat`・`sskrc/ui-kit` の 3 つに Contents: read が要ります (トークンは 0600 の一時ファイルのヘッダとして渡し、コマンドラインには載せない)。

## 束を作り直して配る (メンテナ向け)

```bash
# 1. ディレクトリを入れ替えたあと、固める (.assets-dist/<manifest>/ に書き、manifest の sha256 と tag を書き換える)
scripts/assets-dist.py pack web-assets.manifest.json --tag web-assets-YYYYMMDD
# 2. GitHub Releases に上げる
scripts/assets-dist.py upload web-assets.manifest.json
# 3. manifest をコミットする
```

束を足すときは、manifest の `bundles` に 1 行 (`name`・`dir`) を足して pack します。

## 別のプロジェクトが出す束 (WebVensim)

束の行に `repo` と `release_tag` があれば、その束は manifest の Release ではなく、そのリポジトリの Release から取ります。今は WebVensim のエディタ (`webvensim-embed.tar.gz`、`sskrc/WebVensim`) がそうです。WebVensim でタグを打つと、その Release に束が上がります (WebVensim の `docs/EMBEDDING.md`)。こちらで版を上げるのは次の 1 行です。

```bash
# 新しい Release の束を取り、manifest の tag・大きさ・sha256 を書き換える
scripts/assets-dist.py pin web-assets.manifest.json webvensim-embed.tar.gz --tag vX.Y.Z
scripts/assets-dist.py ensure web-assets.manifest.json
# 取り決めの名 (wv-embed/1) が変わっていないか、Worker の名前が Caddy の規則に合うか
(cd apps/frontend-web && npx vitest run --configLoader runner src/components/FileExplorer/Viewers/Specialized/__tests__/webvensimEmbed.test.ts)
```

取り決めの名が同じなら、コードは変えずに manifest だけをコミットします。名が変わったら、`VensimPreview` を新しい取り決めに合わせます。`pack` と `upload` はこの束に触りません。2GiB (Release のアセットの上限) を超える束は、pack が `*.partNN` に分け、取るときに繋ぎます。モデルの sha256 は Hugging Face の上流の LFS oid と同じことを確かめてあります。
