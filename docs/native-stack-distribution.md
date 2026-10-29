# git に載せない資産の配布 (native-stack と web-assets)

数百 MB を超えるファイルは git のリポジトリに置けないので、GitHub Releases (と、モデルは Hugging Face) から配ります。リポジトリにコミットするのは manifest (リリースのタグ・束ごとの sha256) だけです。道具は [scripts/assets-dist.py](../scripts/assets-dist.py) の 1 つで、2 つの manifest を同じ形で扱います。

| manifest | 中身 | 置き場所 |
| --- | --- | --- |
| [native-stack.manifest.json](../native-stack.manifest.json) | llama.cpp / whisper.cpp のプレビルドのバイナリ、ソース、モデル | コンテナの `/var/lib/rag-system/native-stack` (`RAG_NATIVE_STACK_ROOT`)。手元で使うときは `native-stack/` |
| [web-assets.manifest.json](../web-assets.manifest.json) | フロントエンドの大きなランタイム (EmulatorJS・Ruffle・Scratch のエディター・WebVensim のエディタ) | `apps/frontend-web/public/` の下 |

## 束と選び方

manifest の `bundles` は、ディレクトリ 1 つを固めた束です。native の束には、部品 (`component`)・機械 (`machine`)・計算のバックエンド (`backend`) の印が付きます。`files` は URL から取るモデルです。

| 部品 | 束 |
| --- | --- |
| `llama` (埋め込みサーバー、メインのノード) | `llama.cpp-b10087-{cpu,cpu-arm64,cuda13.2,openvino,vulkan,vulkan-arm64}`、モデル `bge-m3-q8_0.gguf` |
| `whisper` (文字起こし、`INSTALL_AI_WHISPER`) | `whisper.cpp-v1.9.1-{cpu,cpu-arm64}`・`whisper.cpp-cuda13.2`・`whisper.cpp-rocm-v1.8.4-{rocm-gfx110X,rocm-gfx1150,rocm-gfx1151,rocm-gfx120X,vulkan}`、モデル `ggml-large-v3-turbo.bin` |
| `source` | `native-src` (ソースのツリー。モデルは除く) |

セットアップは、ノードに要る束だけを取ります (`native_selection`): 機械はホストの `uname -m`、バックエンドは CPU に加えて、コンテナの GPU (`scripts/setup/gpu_probe.py` が `/etc/rag-system/gpu.json` に書いたもの) が NVIDIA なら CUDA、AMD なら ROCm、Intel なら OpenVINO、GPU があれば Vulkan (自分の版が動かない GPU のため。Pascal の NVIDIA など)。x86_64 で GPU の無い機械は、CPU の束とソースとモデルだけを取ります。

## セットアップでの流れ

1. ホスト: コンテナを起動して GPU を調べたあと、`Ensuring native-stack assets`・`Ensuring web assets` の段が、要る束を `.assets-cache/` (sha256 の名前) に取ります。取ってあれば何もしません。dev では web-assets をホストの木にも展開します (Vite がホストの木を配るため)。
2. ホスト: 送る段の `assets` のジョブが、コンテナの `/var/lib/rag-system/assets-cache/` に無い束だけを送ります。2 回目からは、変わった束だけが動きます。
3. コンテナ: workers の段の最初 (`unpack_assets`) が、native の束を `RAG_NATIVE_STACK_ROOT` に、web-assets の束を木に展開します。束のディレクトリの `.bundle-sha256` が同じなら、展開し直しません。展開したファイルの時刻は、アーカイブの時刻ではなく展開した時刻です。同じバイト列で作るリリースは時刻を 0 にそろえるので、そのままでは大きさの同じ新しいファイルを、Caddy や Vite が「変わっていない」と答えてしまいます。モデルはキャッシュからのハードリンクで置きます。

木 (ソース) は、git が追跡するファイルだけを送ります (`build_and_push_payload_archive`)。native-stack と web-assets は束で別に送るので、木には入りません。

## 手で取る

```bash
# 手元の native-stack/ に、この機械の CPU の束を
scripts/assets-dist.py ensure native-stack.manifest.json --select machine=x86_64 --select backend=cpu,cuda,vulkan
# 全部 (選ばないと全部)
scripts/assets-dist.py ensure native-stack.manifest.json
scripts/assets-dist.py ensure web-assets.manifest.json
# 手元を manifest と照らす
scripts/assets-dist.py verify native-stack.manifest.json
```

private のリポジトリなので、Releases から取るには認証が要ります。`gh auth login` してあればそのまま動きます。gh が無ければ `GITHUB_TOKEN` (Fine-grained PAT / Contents: read-only) を設定すると、curl と API で取ります (トークンは 0600 の一時ファイルのヘッダとして渡し、コマンドラインには載せない)。Hugging Face のモデルは public なので認証は要りません。

## 束を作り直して配る (メンテナ向け)

```bash
# 1. ディレクトリを入れ替えたあと、固める (.assets-dist/<manifest>/ に書き、manifest の sha256 と tag を書き換える)
scripts/assets-dist.py pack native-stack.manifest.json --tag native-stack-YYYYMMDD
# 2. GitHub Releases に上げる
scripts/assets-dist.py upload native-stack.manifest.json
# 3. manifest をコミットする
```

束を足すときは、manifest の `bundles` に 1 行 (`name`・`dir`・印) を足して pack します。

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
