# native-stack の配布

`native-stack/` (llama.cpp / whisper.cpp のプレビルドバイナリとモデル、約 9.6GB) は git 管理外です。数百 MB を超えるファイルが多く、GitHub のリポジトリには置けないためです。
配布は GitHub Releases + Hugging Face で行い、リポジトリには [native-stack.manifest.json](../native-stack.manifest.json) (リリースタグと sha256) だけをコミットします。

## 構成

| 配布物 | 供給元 | サイズ | 内容 |
| --- | --- | --- | --- |
| `native-src.tar.gz` | GitHub Releases | 約 19MB | `native/` のソースツリー (build 成果物・モデル実体を除く) |
| `prebuilt-binaries.tar.gz` | GitHub Releases | 約 1.9GB | `prebuilt-binaries/` 全体 (同一 .so はハードリンク化済み) |
| `ggml-large-v3-turbo.bin` | Hugging Face | 約 1.6GB | whisper.cpp 用モデル → `native/whisper.cpp/models/` |
| `bge-m3-q8_0.gguf` | Hugging Face | 約 634MB | BGE-M3 埋め込みモデル → `native/llama.cpp/models/` |

`native-stack/work` と `native-stack/build` はビルド作業領域で、本番では使わないため配布しません
(ソースからの再ビルド時に自動生成されます)。

## セットアップでの利用

[async-setup.sh](../async-setup.sh) が `Ensuring native-stack assets` ステップで
`scripts/native-stack-dist.sh ensure` を呼び、無いものだけをダウンロード・sha256 検証・展開します。
既に `native-stack/` が揃っているマシンでは何もしません。

手動で取得する場合:

```bash
scripts/native-stack-dist.sh ensure    # アーカイブ + モデルをまとめて取得
scripts/native-stack-dist.sh models    # モデルだけ取得
scripts/native-stack-dist.sh verify    # ローカルを manifest と照合
```

private リポジトリのため、Releases からの取得には認証が必要です。
`gh auth login` 済みならそのまま動きます。gh が無い環境では
`GITHUB_TOKEN` (Fine-grained PAT / Contents: read-only) を設定すると curl + API で取得します。
Hugging Face のモデルは public なので認証不要です。

## バイナリを更新して再配布する手順 (メンテナ向け)

```bash
# 1. native-stack/ を更新した後、パックする (dedupe も自動実行)
scripts/native-stack-dist.sh pack native-stack-YYYYMMDD

# 2. GitHub Releases にアップロード
scripts/native-stack-dist.sh upload

# 3. 更新された native-stack.manifest.json をコミット・プッシュ
```

タグが変わると、各マシンは次回セットアップ時に `.dist-release` マーカーとの差分を検出して
自動で再取得します。

## アーカイブの分割・重複の除去・モデルの検証

- アーカイブが 2GiB (GitHub Release のアセット上限) を超えた場合、pack が自動で
  `*.tar.gz.partNN` に分割し、fetch が結合します。現在の `prebuilt-binaries.tar.gz` は
  1.98GB で上限ぎりぎりのため、バイナリを追加すると分割配布に切り替わります。
- `dedupe` は `prebuilt-binaries/` 内の同一内容ファイル (1MiB 以上) をハードリンク化します。
  CUDA ランタイム (`libcublasLt.so.13` 485MB×2) や ROCm の `librocroller.so.1` (160MB×8) が
  対象で、約 2.4GB 削減されます。tar はハードリンクを 1 回だけ格納するため、
  アーカイブもその分だけ小さくなります。
- モデルの sha256 は Hugging Face 上流の LFS oid と一致することを確認済みです。

## フロントエンドの大きなランタイム (web-assets)

Scratch エディター (`apps/frontend-web/public/libs/scratch/gui/`, 約 55MB) のように git に載せたくない
静的アセットは、同じ仕組みの [scripts/web-assets-dist.sh](../scripts/web-assets-dist.sh) で配布します。
リポジトリには [web-assets.manifest.json](../web-assets.manifest.json) だけをコミットし、
`async-setup.sh` の「Ensuring web assets」ステップが `ensure` を呼びます (展開済みで同タグならスキップ)。

```bash
scripts/web-assets-dist.sh ensure                 # 無ければ取得・sha256 検証・展開
scripts/web-assets-dist.sh pack web-assets-YYYYMMDD   # 更新時: アーカイブ作成 + manifest 更新
scripts/web-assets-dist.sh upload                 # GitHub Releases へアップロード
```

配布対象を増やすときはスクリプト先頭の `TARGETS` に「アーカイブ名 → 展開先」を 1 行足します。
